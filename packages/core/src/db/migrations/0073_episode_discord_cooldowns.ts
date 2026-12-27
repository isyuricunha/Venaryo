import type { Migration } from './types.js';

// Durable route/global rate limits for personal episode deliveries. Keys are
// opaque resource fingerprints, not URLs, credentials or viewer identifiers.
const ddl = `
CREATE TABLE episode_discord_cooldowns (
  scope TEXT PRIMARY KEY,
  not_before BIGINT NOT NULL
);
CREATE INDEX episode_discord_cooldown_expiry ON episode_discord_cooldowns(not_before);
`;

export const episodeDiscordCooldowns: Migration = {
  id: 73,
  name: 'episode_discord_cooldowns',
  up: { sqlite: ddl, postgres: ddl },
};
