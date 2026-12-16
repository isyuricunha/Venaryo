import { Router } from 'express';
import {
  createLogger,
  constants,
  AuthTokensRepository,
  UserRepository,
} from '@aiostreams/core';
import { z } from 'zod';
import { loginRateLimiter } from '../../middlewares/ratelimit.js';
import { createResponse } from '../../utils/responses.js';
import {
  getMailSettings,
  assertMailReady,
  sendMail,
  renderResetEmail,
  absoluteUrl,
} from '../../utils/mail.js';

const logger = createLogger('user-recovery');

const router: Router = Router();

const APIError = constants.APIError;

const emailSchema = z.string().email().transform((v) => v.trim().toLowerCase());

// POST /user/forgot-password — always responds the same way, so the endpoint
// cannot be used to enumerate which emails have accounts.
router.post(
  '/forgot-password',
  loginRateLimiter,
  async (req, res, next) => {
    const body = z.object({ email: emailSchema }).safeParse(req.body ?? {});
    if (!body.success) {
      // Same generic answer as a valid request: no enumeration either way.
      res.status(200).json(
        createResponse({
          success: true,
          detail:
            'If that email has an account, a password reset link was sent.',
        })
      );
      return;
    }

    try {
      const settings = getMailSettings();
      assertMailReady(settings);
      const found = await UserRepository.findByEmail(body.data.email);
      if (found) {
        const created = await AuthTokensRepository.create('password-reset', {
          email: body.data.email,
          uuid: found.uuid,
          // Self-service: the requester identifies itself by the email.
          createdBy: body.data.email,
          ttlMs: settings.resetTtlHours * 3_600_000,
        });
        const link = absoluteUrl(`reset/${created.token}`);
        const expiresAt = new Date(created.expiresAt);
        await sendMail({
          to: body.data.email,
          ...renderResetEmail(link, expiresAt),
        });
        logger.info(
          { resetId: created.id },
          'password reset link sent (self-service)'
        );
      } else {
        // No raw email in logs: probed addresses stay out of log aggregation.
        logger.info('password reset requested for unknown email; ignored');
      }
      res.status(200).json(
        createResponse({
          success: true,
          detail:
            'If that email has an account, a password reset link was sent.',
        })
      );
    } catch (error) {
      if (error instanceof APIError) {
        next(error);
        return;
      }
      logger.error(error);
      next(new APIError(constants.ErrorCode.INTERNAL_SERVER_ERROR));
    }
  }
);

// POST /user/reset-password — consume a reset token and set the new password.
router.post(
  '/reset-password',
  loginRateLimiter,
  async (req, res, next) => {
    const body = z
      .object({ token: z.string().min(1).max(512), password: z.string().min(6).max(255) })
      .safeParse(req.body ?? {});
    if (!body.success) {
      next(new APIError(constants.ErrorCode.MISSING_REQUIRED_FIELDS));
      return;
    }

    try {
      const row = await AuthTokensRepository.findValid(
        body.data.token,
        'password-reset'
      );
      if (!row?.uuid) {
        next(new APIError(constants.ErrorCode.INVALID_TOKEN));
        return;
      }

      // Burn first: a reset link works exactly once, even under a race.
      // Unlike invites, a burned reset token is NOT restored on failure on
      // purpose: the token holder already proved control of the email, and a
      // partially-applied reset (new hash written, config re-encryption
      // pending) must never be retried with the same link. The user simply
      // requests a fresh link.
      await AuthTokensRepository.markUsed(row.id);

      try {
        await UserRepository.resetPasswordViaRecovery(
          row.uuid,
          body.data.password
        );
        logger.info({ uuid: row.uuid }, 'password reset via email link');
        res.status(200).json(
          createResponse({
            success: true,
            detail: 'Password updated. You can sign in with the new password.',
          })
        );
      } catch (error) {
        logger.error(
          { uuid: row.uuid, err: error instanceof Error ? error.message : error },
          'password reset failed after token burn'
        );
        throw error;
      }
    } catch (error) {
      if (error instanceof APIError) {
        next(error);
        return;
      }
      logger.error(error);
      next(new APIError(constants.ErrorCode.INTERNAL_SERVER_ERROR));
    }
  }
);

export default router;
