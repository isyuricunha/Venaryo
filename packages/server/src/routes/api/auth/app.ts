import { Router, type Request, type Response } from 'express';
import { createLogger } from '@aiostreams/core';
import { loginRateLimiter } from '../../../middlewares/ratelimit.js';
import { consumeAppCode } from '../../../utils/app-auth.js';
import { viewerDenial } from '../../../viewer-access.js';
import { authenticationResult, resolveSignIn } from '../../jellyfin/users.js';
import { resolveConfig, requestOrigin } from '../../jellyfin/context.js';

/*
 * The other half of the Discord sign-in for bundled apps: the callback hands
 * the app a one-time code through `aiostreams://`, and the app trades it here
 * for the token it could not have received as a cookie.
 */

const router: Router = Router();
const logger = createLogger('server');

function refuse(res: Response, status: number, error: string): void {
  res.set('Cache-Control', 'no-store');
  res.status(status).json({ error });
}

// POST /auth/app/exchange — redeem a code for a token, once, with the verifier.
router.post('/app/exchange', loginRateLimiter, async (req, res) => {
  const body = (req.body ?? {}) as { code?: unknown; verifier?: unknown };
  const code = typeof body.code === 'string' ? body.code : '';
  const verifier = typeof body.verifier === 'string' ? body.verifier : '';
  if (!code || !verifier) return refuse(res, 400, 'invalid_request');

  const entry = consumeAppCode(code, verifier);
  if (!entry) {
    // Unknown, expired or unverifiable: one answer, so probing learns nothing.
    logger.warn('An app presented a sign-in code that could not be redeemed');
    return refuse(res, 401, 'invalid_code');
  }

  try {
    const reason = viewerDenial(entry.uuid, '');
    if (reason) return refuse(res, 403, reason);
    const userData = await resolveConfig(entry.uuid, entry.encryptedPassword);
    if (!userData) {
      logger.error({ uuid: entry.uuid }, 'App sign-in config failed to resolve');
      return refuse(res, 401, 'session');
    }
    // Empty name = the owner profile of that config.
    const profile = resolveSignIn(userData, '');
    if (!profile) {
      logger.error({ uuid: entry.uuid }, 'App sign-in profile has no owner');
      return refuse(res, 401, 'session');
    }
    const auth = await authenticationResult(
      req,
      entry.uuid,
      entry.encryptedPassword,
      userData,
      profile
    );
    const token = auth.AccessToken ?? '';
    if (!token) {
      logger.error({ uuid: entry.uuid }, 'App sign-in produced no access token');
      return refuse(res, 401, 'session');
    }
    res.set('Cache-Control', 'no-store');
    const origin = requestOrigin(req);
    // The mount must be the profile's own: a sign-in may have started from
    // another mount's page, and a token is refused anywhere but its profile's.
    const alias = [auth.User?.Name, entry.alias].find(
      (value): value is string =>
        !!value && /^[a-zA-Z0-9_-]+$/.test(value)
    );
    // A Discord profile is served from its own mount; anything else falls back
    // to the unscoped one. The app stores credentials under this exact base.
    const base = alias ? `${origin}/jellyfin/u/${alias}` : `${origin}/jellyfin`;
    res.json({
      server: origin,
      base,
      serverId: auth.ServerId,
      token,
      userId: auth.User?.Id ?? '',
      name: auth.User?.Name,
      alias,
      client: entry.client,
    });
    logger.info({ client: entry.client }, 'App sign-in redeemed its code');
  } catch (error) {
    logger.error(
      { err: error instanceof Error ? error.message : String(error) },
      'App sign-in exchange failed'
    );
    refuse(res, 500, 'failed');
  }
});

export default router;
