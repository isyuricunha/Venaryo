import {
  allowMember,
  denyMember,
  hasRole,
  discordApi as DISCORD_API,
} from '../../../discord-membership.js';
import { viewerDenial } from '../../../viewer-access.js';
import { Router, type Request, type Response } from 'express';
import {
  config as appConfig,
  constants,
  createLogger,
  decryptString,
  UserRepository,
  ConfigProfileRepository,
  sanitiseNextPath,
  normaliseAlias,
  resolveConfigAlias,
} from '@aiostreams/core';
import { loginRateLimiter } from '../../../middlewares/ratelimit.js';
import {
  setDiscordStateCookie,
  readDiscordStateCookie,
  clearDiscordStateCookie,
} from '../../../middlewares/auth.js';
import { authenticationResult, resolveSignIn } from '../../jellyfin/users.js';
import { resolveConfig, requestOrigin } from '../../jellyfin/context.js';
import { createResponse } from '../../../utils/responses.js';
import {
  issueAppCode,
  isAppClient,
  isPkceChallenge,
  type AppClient,
} from '../../../utils/app-auth.js';

const router: Router = Router();
const logger = createLogger('server');

// A Discord profile has its own UUID. An alias mount only accepts tokens
// for its own configuration. Use the unscoped document directly since a
// gateway may redirect /web/ to the default alias.
const player = '/jellyfin/web/index.html';

/** What a bundled app registered before the sign-in started. */
interface AppHandoff {
  client: AppClient;
  challenge: string;
}

type DiscordFailure =
  | 'unavailable'
  | 'expired'
  | 'cancelled'
  | 'membership'
  | 'pending'
  | 'blocked'
  | 'maintenance'
  | 'role'
  | 'email'
  | 'capacity'
  | 'session';

// Only fixed reasons reach the browser, never provider text or identity data.
function failToPlayer(
  res: Response,
  playerPath: string,
  reason: DiscordFailure = 'unavailable'
): void {
  res.redirect(302, `${playerPath}#discord-error=${reason}`);
}

interface DiscordUser {
  id: string;
  username: string;
  avatar?: string | null;
  discriminator?: string;
  global_name: string | null;
  verified?: boolean;
  email?: string | null;
}

interface DiscordGuildMember {
  roles: string[];
  pending: boolean | null;
  nick: string | null;
}

const isDiscordConfigured = (): boolean =>
  appConfig.discord.enabled &&
  appConfig.discord.clientId !== '' &&
  appConfig.discord.clientSecret !== '';

/** The owner config that Discord profiles inherit live, same as invite flow. */
const resolveInheritableSource = async (): Promise<{
  uuid: string;
  password: string;
} | null> => {
  const sourceUuid = appConfig.mail.inheritFromUuid;
  if (!sourceUuid) return null;
  const stored = await ConfigProfileRepository.secretForUuid(sourceUuid);
  if (!stored) return null;
  const { success, data } = decryptString(stored.encryptedPassword);
  if (!success || !data) return null;
  return { uuid: sourceUuid, password: data };
};

const discordTokenExchange = async (
  code: string,
  redirectUri: string
): Promise<{
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
}> => {
  const { success, data } = decryptString(appConfig.discord.clientSecret);
  if (!success) throw new Error('failed to decrypt the Discord client secret');
  const res = await fetch(`${DISCORD_API}/oauth2/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: appConfig.discord.clientId,
      client_secret: data,
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri,
    }),
  });
  if (!res.ok) {
    logger.warn({ status: res.status }, 'Discord token exchange failed');
    throw new Error('token exchange failed');
  }
  const body = (await res.json()) as { access_token?: string };
  if (!body.access_token)
    throw new Error('token response missing access token');
  return { ...body, access_token: body.access_token };
};

const discordJson = async (
  token: string,
  path: string
): Promise<unknown | null> => {
  const res = await fetch(`${DISCORD_API}${path}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    // 404 means "not a member": consume the attempt, never retry (Discord
    // bans IPs that repeat 401/403/429 and discourages repeating 404s).
    logger.warn({ status: res.status, path }, 'Discord API call failed');
    if (res.status === 404 && path.endsWith('/member')) return null;
    throw new Error('Discord API unavailable');
  }
  return (await res.json()) as unknown;
};

const resolvePlayerPath = (req: Request): string => {
  const next = sanitiseNextPath(req.query.next, player);
  return /^\/jellyfin\/(?:u\/[a-zA-Z0-9_-]+\/)?web(?:\/(?:index\.html)?)?$/.test(
    next
  )
    ? next
    : player;
};

// GET /auth/discord/start — bind a nonce, redirect to Discord's consent screen.
router.get('/discord/start', loginRateLimiter, (req, res) => {
  if (!appConfig.discord.enabled)
    return failToPlayer(res, resolvePlayerPath(req));
  if (!isDiscordConfigured()) {
    logger.warn('Discord sign-in attempted but not configured');
    return failToPlayer(res, resolvePlayerPath(req));
  }

  const playerPath = resolvePlayerPath(req);
  // A bundled app asks for the code handoff and proves it holds a PKCE verifier.
  const client = isAppClient(req.query.client) ? req.query.client : undefined;
  const challenge = isPkceChallenge(req.query.code_challenge)
    ? req.query.code_challenge
    : undefined;
  if (req.query.client !== undefined && (!client || !challenge)) {
    logger.warn(
      'Discord sign-in for an app arrived without a valid PKCE challenge'
    );
    return failToPlayer(res, playerPath);
  }
  const nonce = crypto.randomUUID().replace(/-/g, '');
  logger.info(
    { client: client ?? null, challenge: Boolean(challenge), next: playerPath },
    'Discord sign-in started'
  );
  setDiscordStateCookie(req, res, {
    n: nonce,
    p: playerPath,
    ...(client ? { c: client } : {}),
    ...(challenge ? { v: challenge } : {}),
  });

  const params = new URLSearchParams({
    client_id: appConfig.discord.clientId,
    response_type: 'code',
    scope: 'identify guilds.members.read email',
    redirect_uri: `${requestOrigin(req)}/api/v1/auth/discord/callback`,
    state: nonce,
  });
  res.redirect(
    302,
    `https://discord.com/oauth2/authorize?${params.toString()}`
  );
});

// GET /auth/discord/callback — verify, gate, resolve or create, sign in.
router.get('/discord/callback', loginRateLimiter, async (req, res) => {
  const blob = readDiscordStateCookie(req);
  clearDiscordStateCookie(res);
  const playerPath = blob?.p ?? player;
  // Only a state blob that carried both fields can hand a code back to an app.
  const handoff: AppHandoff | undefined =
    blob?.c && blob.v ? { client: blob.c, challenge: blob.v } : undefined;
  logger.info(
    { state: Boolean(blob), app: handoff?.client ?? null },
    'Discord callback arrived'
  );

  try {
    // Issuer identification (RFC 9207): only accept Discord's own responses.
    if (req.query.iss !== 'https://discord.com') {
      logger.warn('Discord callback carried a wrong issuer');
      return failToPlayer(res, playerPath, 'expired');
    }
    if (!blob || blob.n !== String(req.query.state ?? '')) {
      logger.warn('Discord callback failed state validation');
      return failToPlayer(res, playerPath, 'expired');
    }
    if (typeof req.query.error === 'string') {
      logger.info({ error: req.query.error }, 'user denied Discord consent');
      return failToPlayer(res, playerPath, 'cancelled');
    }
    if (!isDiscordConfigured()) return failToPlayer(res, playerPath);

    const code = String(req.query.code ?? '');
    if (!code) return failToPlayer(res, playerPath);

    const grant = await discordTokenExchange(
      code,
      `${requestOrigin(req)}/api/v1/auth/discord/callback`
    );

    const accessToken = grant.access_token;
    const user = (await discordJson(
      accessToken,
      '/users/@me'
    )) as DiscordUser | null;
    const member = (await discordJson(
      accessToken,
      `/users/@me/guilds/${appConfig.discord.guildId}/member`
    )) as DiscordGuildMember | null;

    if (!user || !user.id || !user.username) {
      logger.warn('Discord identity fetch failed');
      return failToPlayer(res, playerPath);
    }

    // Membership, role and email gates apply on every sign-in.
    if (!member) {
      await denyMember(user.id);
      logger.info(
        { discordId: user.id },
        'not a member of the configured guild'
      );
      return failToPlayer(res, playerPath, 'membership');
    }
    if (member.pending === true) {
      await denyMember(user.id);
      logger.info({ discordId: user.id }, 'guild membership still pending');
      return failToPlayer(res, playerPath, 'pending');
    }
    if (!hasRole(member.roles)) {
      await denyMember(user.id);
      logger.info({ discordId: user.id }, 'no allowed Discord role');
      return failToPlayer(res, playerPath, 'role');
    }
    if (!user.email || !user.verified) {
      logger.info({ discordId: user.id }, 'no verified Discord email');
      return failToPlayer(res, playerPath, 'email');
    }

    // Existing account: sign straight in. Unique discord_id → one profile per account.
    const existing = await UserRepository.findByDiscordId(user.id);
    if (existing) {
      await allowMember(existing.uuid, user, grant);
      return completeSignIn(
        req,
        res,
        playerPath,
        existing.uuid,
        existing.encryptedPassword,
        handoff
      );
    }

    // Quota before creation.
    const max = appConfig.discord.maxAccounts;
    if (max > 0) {
      const count = await UserRepository.countDiscordLinked();
      if (count >= max) {
        logger.info({ discordId: user.id }, 'Discord profile quota reached');
        return failToPlayer(res, playerPath, 'capacity');
      }
    }

    const source = await resolveInheritableSource();
    if (!source) {
      logger.error('no inheritable source configuration for Discord sign-up');
      return failToPlayer(res, playerPath);
    }

    // Discord itself is the credential: the profile password is random noise
    // that nobody is ever given.
    const randomPassword = crypto.randomUUID() + crypto.randomUUID();

    const config = {
      parentConfig: {
        uuid: source.uuid,
        password: source.password,
        mergeStrategies: {},
      },
      presets: [],
    } as unknown as import('@aiostreams/core').UserData;

    const { uuid, encryptedPassword } = await UserRepository.createUser(
      config,
      randomPassword,
      user.email,
      {
        skipAddonReachability: true,
        parentUuid: source.uuid,
        bypassAccessKey: true,
      }
    );
    try {
      await UserRepository.setDiscordIdentity(uuid, user.id, user.username);
    } catch (error) {
      // Only a concurrent sign-in for the same Discord account can claim the
      // unique discord_id between our lookup and this update; anything else
      // is a real failure and rethrows. Fall back to the winner's profile
      // instead of failing the login (design: account resolution falls back
      // to the existing profile).
      const message = error instanceof Error ? error.message : String(error);
      const duplicate =
        message.includes('UNIQUE constraint failed: users.discord_id') ||
        (message.includes('duplicate key') &&
          message.includes('users_discord_id'));
      if (!duplicate) throw error;
      const winner = await UserRepository.findByDiscordId(user.id).catch(
        () => null
      );
      if (winner) {
        await allowMember(winner.uuid, user, grant);
        return completeSignIn(
          req,
          res,
          playerPath,
          winner.uuid,
          winner.encryptedPassword,
          handoff
        );
      }
      throw error;
    }

    // Profile alias = the Discord username, so the sign-in form accepts it
    // like an invited profile's name. A collision falls back to appending a
    // short discord_id, keeping one recognizable name per account. A losing
    // alias race only costs the alias: the profile still signs in via
    // completeSignIn below.
    // Aliases are lowercase wherever a mount is matched, so save it that way.
    const aliasCandidate = normaliseAlias(
      user.username.slice(0, 24).replace(/[^a-zA-Z0-9_-]/g, '_')
    );
    try {
      const profile = await ConfigProfileRepository.save(aliasCandidate, {
        uuid,
        encryptedPassword,
        label: aliasCandidate,
      });
      if (profile) {
        await ConfigProfileRepository.update(aliasCandidate, profile.id, {
          alias: aliasCandidate,
        });
      }
    } catch (error) {
      const collision = `${aliasCandidate}_${user.id.slice(-6)}`;
      try {
        const profile = await ConfigProfileRepository.save(collision, {
          uuid,
          encryptedPassword,
          label: collision,
        });
        if (profile) {
          await ConfigProfileRepository.update(collision, profile.id, {
            alias: collision,
          });
        }
      } catch (fallbackError) {
        logger.warn(
          {
            err:
              fallbackError instanceof Error
                ? fallbackError.message
                : String(fallbackError),
          },
          'Discord profile alias registration failed; sign-in still proceeds'
        );
      }
    }

    await allowMember(uuid, user, grant);
    return completeSignIn(
      req,
      res,
      playerPath,
      uuid,
      encryptedPassword,
      handoff
    );
  } catch (error) {
    logger.error(
      { err: error instanceof Error ? error.message : String(error) },
      'Discord sign-in failed'
    );
    return failToPlayer(res, playerPath);
  }
});

async function completeSignIn(
  req: Request,
  res: Response,
  playerPath: string,
  uuid: string,
  encryptedPassword: string,
  app?: AppHandoff
): Promise<void> {
  const reason = viewerDenial(uuid, '');
  if (reason) return failToPlayer(res, playerPath, reason);
  const userData = await resolveConfig(uuid, encryptedPassword);
  if (!userData) {
    logger.error({ uuid }, 'Discord profile config failed to resolve');
    return failToPlayer(res, playerPath, 'session');
  }
  // Empty name = the owner profile of that config.
  const profile = resolveSignIn(userData, '');
  if (!profile) {
    logger.error({ uuid }, 'Discord profile has no owner profile');
    return failToPlayer(res, playerPath, 'session');
  }
  const auth = await authenticationResult(
    req,
    uuid,
    encryptedPassword,
    userData,
    profile
  );
  const token = auth.AccessToken ?? '';
  if (!token) {
    logger.error({ uuid }, 'Discord sign-in produced no access token');
    return failToPlayer(res, playerPath, 'session');
  }
  // Remember only a public alias. Personal addresses may contain credentials.
  const alias =
    /^\/jellyfin\/u\/([a-zA-Z0-9_-]+)\/web(?:\/(?:index\.html)?)?$/.exec(
      playerPath
    )?.[1];
  const publicAlias = alias ?? auth.User?.Name;
  if (app) {
    // The app runs its interface from its own origin and never sees this
    // cookie, so it redeems a one-time code bound to its PKCE verifier.
    const code = issueAppCode({
      uuid,
      encryptedPassword,
      alias: publicAlias,
      challenge: app.challenge,
      client: app.client,
    });
    const handoff = new URLSearchParams({
      code,
      server: requestOrigin(req),
    });
    if (publicAlias) handoff.set('alias', publicAlias);
    logger.info({ client: app.client }, 'Discord sign-in handed to an app');
    return res.redirect(302, `aiostreams://auth?${handoff.toString()}`);
  }
  // Fragment, not query: the token never reaches any server log.
  const fragment = new URLSearchParams({ 'discord-token': token });
  if (alias) fragment.set('from', alias);
  // A token is refused at any mount but its own, so land on the profile's
  // mount instead of the one the sign-in happened to start from.
  const own = await ownMountAlias(uuid);
  const target = own ? `/jellyfin/u/${own}/web/index.html` : player;
  res.redirect(302, `${target}#${fragment}`);
}

/** The alias whose mount resolves to this configuration, if it has one. */
async function ownMountAlias(uuid: string): Promise<string | null> {
  try {
    for (const [name, target] of await ConfigProfileRepository.aliasMap()) {
      if (target.uuid !== uuid) continue;
      const resolved = await resolveConfigAlias(name);
      if (resolved?.uuid === uuid) return name;
    }
  } catch (error) {
    logger.warn(
      { err: error instanceof Error ? error.message : String(error) },
      'Could not resolve the mount alias for a Discord sign-in'
    );
  }
  return null;
}

export default router;
