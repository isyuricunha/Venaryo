import {
  Router,
  type Request,
  type Response,
  type NextFunction,
} from 'express';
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
    .trim()
    .toLowerCase()
    .min(2)
    .max(64)
    .regex(
      /^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])$/,
      'Usernames use a-z, 0-9, dot, dash or underscore (2-64 chars), starting and ending with a letter or number'
    ),
  password: z.string().min(6).max(255),
});

const manualToken = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
type Delivery = 'email' | 'link';

router.use(['/invite/:token', '/invite-link'], (_req, res, next) => {
  res.set('Cache-Control', 'no-store').set('Referrer-Policy', 'no-referrer');
  next();
});

async function metadata(
  token: string,
  delivery: Delivery,
  res: Response,
  next: NextFunction
) {
  try {
    const row = await AuthTokensRepository.findValid(token, 'invite');
    if (!row || row.delivery !== delivery) {
      next(new APIError(constants.ErrorCode.INVALID_TOKEN));
      return;
    }
    res.status(200).json(
      createResponse({
        success: true,
        data: {
          email: row.delivery === 'link' ? null : row.email,
          expiresAt: row.expires_at,
          delivery: row.delivery,
        },
      })
    );
  } catch (error) {
    logger.error(error);
    next(new APIError(constants.ErrorCode.INTERNAL_SERVER_ERROR));
  }
}

// The legacy email routes remain compatible. For manual links, keep the
// capability out of request paths and take it from the JSON body instead.
router.get('/invite/:token', userCreateRateLimiter, (req, res, next) =>
  metadata(String(req.params.token ?? ''), 'email', res, next)
);
router.post('/invite-link/check', userCreateRateLimiter, (req, res, next) => {
  const token = manualToken.safeParse(req.body?.token);
  if (!token.success)
    return next(new APIError(constants.ErrorCode.INVALID_TOKEN));
  return metadata(token.data, 'link', res, next);
});

async function accept(
  token: string,
  delivery: Delivery,
  req: Request,
  res: Response,
  next: NextFunction
) {
  const input = credentials.safeParse(req.body ?? {});
  if (!input.success) {
    next(new APIError(constants.ErrorCode.MISSING_REQUIRED_FIELDS));
    return;
  }

  try {
    const row = await AuthTokensRepository.findValid(token, 'invite');
    if (!row || row.delivery !== delivery) {
      next(new APIError(constants.ErrorCode.INVALID_TOKEN));
      return;
    }

    const username = input.data.username.toLowerCase();
    if (await ConfigProfileRepository.aliasTaken(username)) {
      next(new APIError(constants.ErrorCode.USERNAME_TAKEN));
      return;
    }

    // The invited email is unique per account. Whether the address already
    // accepted, the source profile is not configured, or anything else about
    // the state is broken, the holder gets the same generic answer: no
    // registration state is disclosed. The unique indexes are the source of
    // truth.
    const email = delivery === 'link' ? null : row.email;
    const emailTaken =
      email === null ? null : await UserRepository.findByEmail(email);
    const sourceUuid = getMailSettings().inheritFromUuid;
    let sourcePassword: string | null = null;
    if (sourceUuid) {
      const stored = await ConfigProfileRepository.secretForUuid(sourceUuid);
      if (stored) {
        const { success, data } = decryptString(stored.encryptedPassword);
        if (success && data) sourcePassword = data;
      }
    }
    if (emailTaken || !sourceUuid || !sourcePassword) {
      // Ops-facing diagnosis without disclosing state to the holder.
      logger.debug(
        { inviteId: row.id, emailTaken, sourceConfigured: !!sourceUuid },
        'invite acceptance rejected; generic invalid-token answer returned'
      );
      next(new APIError(constants.ErrorCode.INVALID_TOKEN));
      return;
    }

    // Burn first so two racing accepts can never both create a profile.
    // If the creation itself fails, the token is restored below and stays
    // usable until its expiry.
    if (!(await AuthTokensRepository.markUsed(row.id))) {
      next(new APIError(constants.ErrorCode.INVALID_TOKEN));
      return;
    }

    let created = false;
    try {
      // Live inheritance: the profile references the source configuration
      // (parentConfig) instead of copying it, so source changes made by the
      // owner propagate on every read through mergeConfigs. No instance key
      // is embedded: the profile is server-minted (bypassAccessKey) and
      // inherited profiles are read-only by design.
      const config = {
        parentConfig: {
          uuid: sourceUuid,
          password: sourcePassword,
          mergeStrategies: {},
        },
        presets: [],
      } as unknown as import('@aiostreams/core').UserData;

      const { uuid, encryptedPassword } = await UserRepository.createUser(
        config,
        input.data.password,
        email,
        // The inherited sources come from a profile that already runs in
        // production; an addon being unreachable at acceptance time must
        // not block creating the invited profile.
        {
          skipAddonReachability: true,
          parentUuid: sourceUuid,
          bypassAccessKey: true,
        }
      );

      created = true;
      // Alias = the invited username, so the player sign-in accepts
      // `username` + password directly. The unique index on
      // config_profiles(alias) is the source of truth against races: a
      // losing insert is reported as a taken username and the token is
      // restored below.
      let profile;
      try {
        profile = await ConfigProfileRepository.save(username, {
          uuid,
          encryptedPassword,
          label: username,
        });
        if (profile) {
          const updated = await ConfigProfileRepository.update(
            username,
            profile.id,
            { alias: username }
          );
          if (!updated) {
            throw new Error('alias registration lost the race');
          }
        }
      } catch (error) {
        await UserRepository.deleteUser(uuid, input.data.password);
        created = false;
        logger.warn(
          { username, inviteId: row.id },
          'invite username lost the uniqueness race; token restored'
        );
        await AuthTokensRepository.restore(row.id);
        next(new APIError(constants.ErrorCode.USERNAME_TAKEN));
        return;
      }

      logger.info(
        { uuid, username, inviteId: row.id, inheritedFrom: sourceUuid },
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
      // The apply failed before taking effect; give the token back so the
      // holder can retry until the link expires. A duplicate email (a racing
      // accept, or the address already has an account) answers the same
      // generic INVALID_TOKEN as every other rejected state, with the token
      // restored for the holder.
      if (created) throw error;
      if (
        error instanceof APIError &&
        error.code === constants.ErrorCode.USER_ALREADY_EXISTS
      ) {
        await AuthTokensRepository.restore(row.id).catch(
          (restoreError: unknown) =>
            logger.error(
              {
                inviteId: row.id,
                err:
                  restoreError instanceof Error
                    ? restoreError.message
                    : restoreError,
              },
              'failed to restore invite token after rejected acceptance'
            )
        );
        next(new APIError(constants.ErrorCode.INVALID_TOKEN));
        return;
      }
      if (
        delivery === 'link' &&
        !(
          error instanceof APIError &&
          (
            [
              constants.ErrorCode.USER_INVALID_CONFIG,
              constants.ErrorCode.PARENT_CONFIG_UNAVAILABLE,
            ] as string[]
          ).includes(error.code)
        )
      ) {
        logger.error(
          { inviteId: row.id },
          'manual invite failed; token remains consumed after an uncertain apply'
        );
        throw error;
      }
      await AuthTokensRepository.restore(row.id).catch(
        (restoreError: unknown) =>
          logger.error(
            {
              inviteId: row.id,
              err:
                restoreError instanceof Error
                  ? restoreError.message
                  : restoreError,
            },
            'failed to restore invite token after rejected acceptance'
          )
      );
      logger.error(
        {
          inviteId: row.id,
          err: error instanceof Error ? error.message : error,
        },
        'invited profile creation failed; token restored'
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

router.post('/invite/:token/accept', userCreateRateLimiter, (req, res, next) =>
  accept(String(req.params.token ?? ''), 'email', req, res, next)
);
router.post('/invite-link/accept', userCreateRateLimiter, (req, res, next) => {
  const token = manualToken.safeParse(req.body?.token);
  if (!token.success)
    return next(new APIError(constants.ErrorCode.INVALID_TOKEN));
  return accept(token.data, 'link', req, res, next);
});

export default router;
