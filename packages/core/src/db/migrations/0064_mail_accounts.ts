import type { Migration } from './types.js';

/**
 * Mail-driven account flows (invites and password resets).
 *
 * - `users.email` is optional: accounts created before this migration keep
 *   `NULL`, so nothing has to be backfilled. New accounts are required to
 *   provide one. The unique index is partial so multiple legacy `NULL`s stay
 *   legal on both dialects.
 * - `users.encrypted_password` stores the user's password encrypted with the
 *   instance key — the same technique the repo already uses for
 *   `config_profiles.encrypted_password` and the install-URL blobs. Email
 *   password resets must re-encrypt the user's configuration, which is keyed
 *   by a hash of the current password, so the current password has to be
 *   recoverable server-side for accounts that opted into email recovery.
 * - `auth_tokens` holds single-use, expiring opaque tokens for invites and
 *   password resets. Only the SHA-256 of the token is stored.
 */
const emailColumn = `
  ALTER TABLE users ADD COLUMN email TEXT;
`;

const encryptedPasswordColumn = `
  ALTER TABLE users ADD COLUMN encrypted_password TEXT;
`;

const uniqueEmailSqlite = `
  CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email
    ON users (email) WHERE email IS NOT NULL;
`;

const uniqueEmailPostgres = `
  CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email
    ON users (email) WHERE email IS NOT NULL;
`;

const tokensDdl = `
  CREATE TABLE IF NOT EXISTS auth_tokens (
    id          TEXT PRIMARY KEY,
    type        TEXT NOT NULL CHECK (type IN ('invite', 'password-reset')),
    token_hash  TEXT NOT NULL,
    email       TEXT NOT NULL,
    uuid        TEXT REFERENCES users(uuid) ON DELETE CASCADE,
    created_by  TEXT NOT NULL,
    expires_at  BIGINT NOT NULL,
    used_at     BIGINT,
    created_at  BIGINT NOT NULL
  );

  CREATE UNIQUE INDEX IF NOT EXISTS idx_auth_tokens_token_hash
    ON auth_tokens (token_hash, type);

  CREATE INDEX IF NOT EXISTS idx_auth_tokens_uuid
    ON auth_tokens (uuid);

  CREATE INDEX IF NOT EXISTS idx_auth_tokens_expires
    ON auth_tokens (expires_at);
`;

export const mailAccounts: Migration = {
  id: 64,
  name: 'mail_accounts',
  up: {
    sqlite: `${emailColumn}
      ${encryptedPasswordColumn}
      ${uniqueEmailSqlite}
      ${tokensDdl}`,
    postgres: `${emailColumn}
      ${encryptedPasswordColumn}
      ${uniqueEmailPostgres}
      ${tokensDdl}`,
  },
};
