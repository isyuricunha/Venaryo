import type { Migration } from './types.js';

// Existing alerts have no delivery state and must never be replayed.
const ddl = `
ALTER TABLE episode_alerts ADD COLUMN discord_due BIGINT;
ALTER TABLE episode_alerts ADD COLUMN discord_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE episode_alerts ADD COLUMN discord_target TEXT;
CREATE INDEX episode_delivery_due ON episode_alerts(discord_due) WHERE discord_due IS NOT NULL;
CREATE TABLE episode_check_history (
  id TEXT PRIMARY KEY,
  finished BIGINT NOT NULL,
  errors INTEGER NOT NULL,
  summary TEXT NOT NULL
);
CREATE INDEX episode_check_failures ON episode_check_history(finished) WHERE errors>0;
CREATE INDEX episode_check_recent ON episode_check_history(finished);
`;

export const episodeDelivery: Migration = {
  id: 72,
  name: 'episode_delivery',
  up: { sqlite: ddl, postgres: ddl },
};
