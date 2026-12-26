import type { Migration } from './types.js';

const ddl = `
CREATE TABLE viewer_avatars (
  uuid TEXT NOT NULL REFERENCES users(uuid) ON DELETE CASCADE,
  profile TEXT NOT NULL,
  image TEXT NOT NULL,
  PRIMARY KEY (uuid, profile)
);
CREATE TABLE discord_memberships (
  uuid TEXT PRIMARY KEY REFERENCES users(uuid) ON DELETE CASCADE,
  avatar TEXT,
  credentials TEXT,
  issued_at BIGINT NOT NULL,
  checked_at BIGINT NOT NULL,
  allowed INTEGER NOT NULL,
  policy TEXT NOT NULL
);`;

export const viewerIdentity: Migration = {
  id: 70,
  name: 'viewer_identity',
  up: { sqlite: ddl, postgres: ddl },
};
