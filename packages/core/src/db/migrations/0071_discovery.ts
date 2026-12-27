import type { Migration } from './types.js';

const ddl = `
CREATE TABLE viewer_interests (
 uuid TEXT NOT NULL REFERENCES users(uuid) ON DELETE CASCADE,
 profile TEXT NOT NULL, item TEXT NOT NULL, reaction TEXT,
 followed BIGINT, checked BIGINT NOT NULL DEFAULT 0, changed BIGINT NOT NULL,
 PRIMARY KEY(uuid, profile, item)
);
CREATE TABLE episode_preferences (
 uuid TEXT NOT NULL REFERENCES users(uuid) ON DELETE CASCADE,
 profile TEXT NOT NULL, language TEXT NOT NULL, resolution TEXT NOT NULL,
 webhook TEXT, PRIMARY KEY(uuid, profile)
);
CREATE TABLE episode_alerts (
 uuid TEXT NOT NULL, profile TEXT NOT NULL, item TEXT NOT NULL,
 episode TEXT NOT NULL, id TEXT NOT NULL UNIQUE, title TEXT NOT NULL,
 body TEXT NOT NULL, created BIGINT NOT NULL, seen INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(uuid, profile, item, episode),
 FOREIGN KEY(uuid, profile, item) REFERENCES viewer_interests(uuid, profile, item) ON DELETE CASCADE
);
CREATE INDEX discovery_recent ON watch_state(last_played_at);
`;

export const discovery: Migration = {
  id: 71,
  name: 'discovery',
  up: { sqlite: ddl, postgres: ddl },
};
