import {
  config,
  createLogger,
  decryptString,
  encryptString,
  getDb,
  sql,
} from '@aiostreams/core';

export const discordApi =
  process.env.AIOSTREAMS_DISCORD_API_URL ?? 'https://discord.com/api';
const logger = createLogger('discord-membership');
const interval = 300_000;
type Grant = {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
};
type Credentials = { access: string; refresh?: string; expires: number };
type Status = {
  checked: number;
  issued: number;
  allowed: boolean;
  policy: string;
};
const memberships = new Map<string, Status>();
const policy = () =>
  JSON.stringify([
    config.discord.clientId,
    config.discord.guildId,
    config.discord.allowedRoleIds,
  ]);
export function hasRole(roles: string[]) {
  const allowed = config.discord.allowedRoleIds
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);
  return !allowed.length || roles.some((role) => allowed.includes(role));
}

export function discordRestriction(uuid: string, iat?: number) {
  const entry = memberships.get(uuid);
  if (!entry) return null;
  if (
    !entry.issued ||
    (iat !== undefined && (!Number.isFinite(iat) || iat < entry.issued))
  )
    return 'reauth';
  if (
    !config.discord.enabled ||
    entry.policy !== policy() ||
    !entry.allowed ||
    Date.now() - entry.checked > interval * 2
  )
    return 'role';
  return null;
}

function seal(grant: Grant) {
  const result = encryptString(
    JSON.stringify({
      access: grant.access_token,
      refresh: grant.refresh_token,
      expires: Date.now() + (grant.expires_in ?? 604800) * 1000,
    })
  );
  if (!result.success || !result.data)
    throw new Error('Could not store Discord authorization');
  return result.data;
}

export async function allowMember(
  uuid: string,
  user: { id: string; avatar?: string | null; discriminator?: string },
  grant: Grant
) {
  const { id, avatar, discriminator } = user;
  const index =
    discriminator && discriminator !== '0'
      ? Number(discriminator) % 5
      : Number((BigInt(id) >> 22n) % 6n);
  const image =
    avatar && /^(a_)?[a-f0-9]{32}$/i.test(avatar)
      ? `https://cdn.discordapp.com/avatars/${id}/${avatar}.png?size=256`
      : `https://cdn.discordapp.com/embed/avatars/${index}.png`;
  const now = Date.now();
  const scope = policy();
  const row = await getDb().one<{
    issued_at: number;
  }>(sql`INSERT INTO discord_memberships
    (uuid,avatar,credentials,issued_at,checked_at,allowed,policy)
    VALUES (${uuid},${image},${seal(grant)},${now},${now},1,${scope})
    ON CONFLICT(uuid) DO UPDATE SET avatar=excluded.avatar,credentials=excluded.credentials,
    issued_at=CASE WHEN discord_memberships.credentials IS NULL THEN excluded.issued_at ELSE discord_memberships.issued_at END,
    checked_at=excluded.checked_at,allowed=1,policy=excluded.policy RETURNING issued_at`);
  memberships.set(uuid, {
    issued: Number(row.issued_at),
    checked: now,
    allowed: true,
    policy: scope,
  });
}

export async function denyMember(discordId: string) {
  const row = await getDb().maybeOne<{ uuid: string }>(
    sql`SELECT uuid FROM users WHERE discord_id=${discordId}`
  );
  if (!row) return;
  const now = Date.now();
  await getDb().exec(
    sql`UPDATE discord_memberships SET allowed=0,checked_at=${now} WHERE uuid=${row.uuid}`
  );
  const entry = memberships.get(row.uuid);
  if (entry) {
    entry.allowed = false;
    entry.checked = now;
  }
}

type Row = {
  uuid: string;
  credentials: string | null;
  issued_at: number | null;
  checked_at: number | null;
  allowed: number | null;
  policy: string | null;
};
async function check(row: Row) {
  if (!row.credentials) return;
  const decoded = decryptString(row.credentials);
  if (!decoded.success) throw new Error('Unreadable grant');
  const auth = JSON.parse(decoded.data) as Credentials;
  let credentials: string | null = row.credentials;
  const scope = policy();
  if (auth.expires < Date.now() + interval && auth.refresh) {
    const secret = decryptString(config.discord.clientSecret);
    if (!secret.success) throw new Error('Unreadable client secret');
    const response = await fetch(discordApi + '/oauth2/token', {
      method: 'POST',
      signal: AbortSignal.timeout(8000),
      redirect: 'error',
      body: new URLSearchParams({
        client_id: config.discord.clientId,
        client_secret: secret.data,
        grant_type: 'refresh_token',
        refresh_token: auth.refresh,
      }),
    });
    if (response.ok) {
      const grant = (await response.json()) as Grant;
      if (!grant.access_token) throw new Error('Incomplete grant');
      credentials = seal({
        ...grant,
        refresh_token: grant.refresh_token ?? auth.refresh,
      });
      // Persist a rotated token before the next network request.
      const saved = await getDb().exec(
        sql`UPDATE discord_memberships SET credentials=${credentials} WHERE uuid=${row.uuid} AND credentials=${row.credentials}`
      );
      if (!saved.rowCount) return;
      row.credentials = credentials;
      auth.access = grant.access_token;
    } else if (
      response.status === 400 &&
      ((await response.json()) as { error?: string }).error === 'invalid_grant'
    )
      credentials = null;
    else throw new Error('Discord refresh unavailable');
  }
  let allowed = false;
  if (credentials) {
    const response = await fetch(
      `${discordApi}/users/@me/guilds/${config.discord.guildId}/member`,
      {
        headers: { Authorization: 'Bearer ' + auth.access },
        signal: AbortSignal.timeout(8000),
        redirect: 'error',
      }
    );
    if (response.ok) {
      const member = (await response.json()) as {
        pending?: boolean;
        roles: string[];
      };
      allowed =
        !member.pending && Array.isArray(member.roles) && hasRole(member.roles);
    } else if (response.status === 401) credentials = null;
    else if (response.status !== 404 && response.status !== 403)
      throw new Error('Discord unavailable');
    else if (response.status === 404) credentials = null;
  }
  const now = Date.now();
  const updated = await getDb()
    .exec(sql`UPDATE discord_memberships SET allowed=${allowed ? 1 : 0}, credentials=${credentials},checked_at=${now},policy=${scope}
    WHERE uuid=${row.uuid} AND credentials=${row.credentials} AND checked_at=${row.checked_at}`);
  if (updated.rowCount)
    memberships.set(row.uuid, {
      allowed,
      issued: credentials ? Number(row.issued_at) : 0,
      checked: now,
      policy: scope,
    });
}

// Load before listening, including accounts that predate renewable OAuth grants.
// No Discord traffic on the playback path. Expired evidence fails closed.
export async function syncMemberships(force = false, loadOnly = false) {
  const rows = await getDb()
    .query<Row>(sql`SELECT u.uuid,m.credentials,m.issued_at,m.checked_at,m.allowed,m.policy FROM users u
    LEFT JOIN discord_memberships m ON m.uuid=u.uuid WHERE u.discord_id IS NOT NULL AND u.legacy_disabled=0`);
  for (const row of rows) {
    const checked = Number(row.checked_at);
    if ((memberships.get(row.uuid)?.checked ?? 0) > checked) continue;
    memberships.set(row.uuid, {
      checked,
      issued: row.credentials ? Number(row.issued_at) : 0,
      allowed: !!row.allowed,
      policy: row.policy ?? '',
    });
  }
  if (loadOnly || !config.discord.enabled) return;
  for (const row of rows) {
    if (
      !row.credentials ||
      (!force &&
        row.policy === policy() &&
        Date.now() - Number(row.checked_at) < interval)
    )
      continue;
    try {
      await check(row);
    } catch {
      logger.warn(
        'Discord membership check unavailable. Retrying on next pass.'
      );
    }
  }
}

export async function startMemberships() {
  await syncMemberships(false, true);
  let running = false;
  setInterval(async () => {
    if (running) return;
    running = true;
    try {
      await syncMemberships();
    } catch {
      logger.error('Could not sync Discord membership state');
    } finally {
      running = false;
    }
  }, 30_000).unref();
}
