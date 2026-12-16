import { Router } from 'express';
import {
  createLogger,
  constants,
  decryptString,
  AuthTokensRepository,
  UserRepository,
  ConfigProfileRepository,
} from '@aiostreams/core';
import { getMailSettings } from '../../utils/mail.js';
import { z } from 'zod';
import { userCreateRateLimiter } from '../../middlewares/ratelimit.js';
import { createResponse } from '../../utils/responses.js';

const logger = createLogger('user-invite');

const router: Router = Router();

const APIError = constants.APIError;

const credentials = z.object({
  username: z
    .string()
    .min(2)
    .max(64)
    .regex(
      /^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])$/,
      'Usernames use a-z, 0-9, dot, dash or underscore (2-64 chars), starting and ending with a letter or number'
    ),
  password: z.string().min(6).max(255),
});

// GET /user/invite/:token — public metadata for the accept screen. Invalid,
// expired and used links all look the same.
router.get('/invite/:token', userCreateRateLimiter, async (req, res, next) => {
  try {
    const token = String(req.params.token ?? '');
    const row = await AuthTokensRepository.findValid(token, 'invite');
    if (!row) {
      next(new APIError(constants.ErrorCode.INVALID_TOKEN));
      return;
    }
    res.status(200).json(
      createResponse({
        success: true,
        data: { email: row.email, expiresAt: row.expires_at },
      })
    );
  } catch (error) {
    logger.error(error);
    next(new APIError(constants.ErrorCode.INTERNAL_SERVER_ERROR));
  }
});

// POST /user/invite/:token/accept — create the invited profile with its own
// username and password. The profile inherits the sources captured in the
// inheritance snapshot and receives no administrative permissions.
router.post(
  '/invite/:token/accept',
  userCreateRateLimiter,
  async (req, res, next) => {
    const input = credentials.safeParse(req.body ?? {});
    if (!input.success) {
      next(new APIError(constants.ErrorCode.MISSING_REQUIRED_FIELDS));
      return;
    }

    try {
      const token = String(req.params.token ?? '');
      const row = await AuthTokensRepository.findValid(token, 'invite');
      if (!row) {
        next(new APIError(constants.ErrorCode.INVALID_TOKEN));
        return;
      }

      const username = input.data.username.toLowerCase();
      if (await ConfigProfileRepository.aliasTaken(username)) {
        next(new APIError(constants.ErrorCode.USERNAME_TAKEN));
        return;
      }

      const snapshotRaw = (getMailSettings().inheritConfigBlob ?? '').trim();
      if (!snapshotRaw) {
        next(
          new APIError(
            constants.ErrorCode.MAIL_NOT_CONFIGURED,
            undefined,
            'No source profile is configured for inherited profiles yet'
          )
        );
        return;
      }
      const { success, data: blob } = decryptString(snapshotRaw);
      if (!success || !blob) {
        throw new APIError(constants.ErrorCode.ENCRYPTION_ERROR);
      }
      const config = JSON.parse(blob) as import('@aiostreams/core').UserData;

      // Burn the token before creating anything: a failed create means the
      // invite is gone and a new one can be sent, but two racing accepts can
      // never both create a profile.
      await AuthTokensRepository.markUsed(row.id);

      try {
        const { uuid, encryptedPassword } = await UserRepository.createUser(
          config,
          input.data.password,
          row.email
        );

        // Alias = the invited username, so the player sign-in accepts
        // `username` + password directly.
        const profile = await ConfigProfileRepository.save(username, {
          uuid,
          encryptedPassword,
          label: username,
        });
        if (profile) {
          await ConfigProfileRepository.update(username, profile.id, {
            alias: username,
          });
        }

        logger.info(
          { uuid, username, inviteId: row.id },
          'invited profile created'
        );
        res.status(201).json(
          createResponse({
            success: true,
            detail: 'Profile created. You can sign in now.',
            data: { uuid, username },
          })
        );
      } catch (error) {
        // The token is already burnt; surface the failure so the operator
        // knows a fresh invite is required.
        logger.error(
          { inviteId: row.id, err: error instanceof Error ? error.message : error },
          'invited profile creation failed after token burn'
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
