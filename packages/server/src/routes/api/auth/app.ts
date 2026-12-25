import { Router, type Request, type Response } from 'express';
import {
  ConfigProfileRepository,
  createLogger,
  resolveConfigAlias,
} from '@aiostreams/core';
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
// The app's interface runs from its own origin, so this endpoint answers its
// preflight; the code is single-use and useless without the verifier.
router.use('/app/exchange', (req, res, next) => {
  res.set('Access-Control-Allow-Origin', '*');
  res.set('Access-Control-Allow-Headers', 'Content-Type');
  res.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.set('Access-Control-Max-Age', '600');
  if (req.method === 'OPTIONS') return void res.status(204).end();
  next();
});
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
      logger.error(
        { uuid: entry.uuid },
        'App sign-in config failed to resolve'
      );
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
      logger.error(
        { uuid: entry.uuid },
        'App sign-in produced no access token'
      );
      return refuse(res, 401, 'session');
    }
    res.set('Cache-Control', 'no-store');
    const origin = requestOrigin(req);
    // The mount must resolve to this configuration. Any of its aliases does;
    // neither the display name (a raw Discord username) nor the page the
    // sign-in started from is guaranteed to. Without one, the unscoped mount
    // still accepts the token.
    let alias: string | undefined;
    try {
      for (const [name, target] of await ConfigProfileRepository.aliasMap()) {
        if (target.uuid !== entry.uuid) continue;
        // The mount resolves configured aliases before stored ones, so confirm
        // this name still leads back here before handing it to the app.
        const resolved = await resolveConfigAlias(name);
        if (resolved?.uuid === entry.uuid) {
          alias = name;
          break;
        }
      }
    } catch (error) {
      logger.warn(
        { err: error instanceof Error ? error.message : String(error) },
        'Could not resolve an alias for an app sign-in'
      );
    }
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
