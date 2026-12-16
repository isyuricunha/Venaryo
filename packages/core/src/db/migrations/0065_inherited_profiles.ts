import type { Migration } from './types.js';

/**
 * Live-inherited profiles.
 *
 * `users.parent_uuid` marks profiles created from an invite that reference a
 * source configuration instead of copying it: their stored config carries
 * `parentConfig` and every read merges the owner's live configuration, so
 * source changes propagate without re-inviting.
 *
 * The index supports the password-rotation sweep: when the source profile's
 * owner changes their password, every inherited profile's embedded
 * `parentConfig.password` must be rotated to keep the live merge working.
 */
const parentColumn = `
  ALTER TABLE users ADD COLUMN parent_uuid TEXT;
`;

const parentIndexSqlite = `
  CREATE INDEX IF NOT EXISTS idx_users_parent_uuid
    ON users (parent_uuid);
`;

const parentIndexPostgres = `
  CREATE INDEX IF NOT EXISTS idx_users_parent_uuid
    ON users (parent_uuid);
`;

export const inheritedProfiles: Migration = {
  id: 65,
  name: 'inherited_profiles',
  up: {
    sqlite: `${parentColumn}
      ${parentIndexSqlite}`,
    postgres: `${parentColumn}
      ${parentIndexPostgres}`,
  },
};
