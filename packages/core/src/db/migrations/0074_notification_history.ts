import type { Migration } from './types.js';

// Records evidence, not message contents or recipient identities. Never replay
// this table. Operational history is retained independently of viewer data.
const ddl = `
CREATE TABLE notification_history (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('catalog', 'episode', 'notice')),
  channel TEXT NOT NULL CHECK (channel IN ('webhook', 'inbox', 'device')),
  state TEXT NOT NULL CHECK (state IN ('attempted','accepted','confirmed','ambiguous','rate_limited','error','published','withdrawn','read','feed_written','queued')),
  at BIGINT NOT NULL,
  finished_at BIGINT,
  item_count INTEGER NOT NULL CHECK (item_count >= 0),
  http_status INTEGER CHECK (http_status BETWEEN 100 AND 599),
  attempt INTEGER CHECK (attempt > 0),
  retry_after_ms BIGINT,
  next_action TEXT CHECK (next_action IN ('retry_scheduled','next_check','abandoned')),
  next_at BIGINT,
  available_at BIGINT,
  expires_at BIGINT
);
CREATE INDEX notification_history_recent ON notification_history(at DESC, id DESC);
CREATE INDEX notification_history_filter ON notification_history(kind, channel, at DESC, id DESC);
CREATE INDEX notification_history_read_at ON venaryo_notice_reads(read_at);
CREATE INDEX notification_history_episode_read ON episode_alerts(created) WHERE seen=1;
`;

export const notificationHistory: Migration = {
  id: 74,
  name: 'notification_history',
  up: { sqlite: ddl, postgres: ddl },
};
