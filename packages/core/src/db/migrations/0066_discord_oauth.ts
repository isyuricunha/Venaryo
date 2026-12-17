import type { Migration } from './types.js';

/**
 * Discord OAuth sign-in.
 *
 * `users.discord_id` links a Discord account to a login-only profile created
 * through the OAuth flow. The unique index enforces one profile per Discord
  * account at the database level; repeated OAuth logins resolve to the same
 * row instead of racing a duplicate insert.
 *
 * `discord_username` is display metadata only (which Discord handle owns the
 * profile); credentials never live here — sign-in is Discord itself.
 */
const columns = `
  ALTER TABLE users ADD COLUMN discord_id TEXT;
  ALTER TABLE users ADD COLUMN discord_username TEXT;
`;

/** Partial unique index keeps owner/legacy rows (NULL discord_id) untouched. */
const sqliteIndex = `
  CREATE UNIQUE INDEX IF NOT EXISTS idx_users_discord_id
    ON users (discord_id)
    WHERE discord_id IS NOT NULL;
`;

const postgresIndex = `
  CREATE UNIQUE INDEX IF NOT EXISTS idx_users_discord_id
    ON users (discord_id)
    WHERE discord_id IS NOT NULL;
`;

export const discordOAuth: Migration = {
  id: 66,
  name: 'discord_oauth',
  up: {
    sqlite: `${columns}
      ${sqliteIndex}`,
    postgres: `${columns}
      ${postgresIndex}`,
  },
};
