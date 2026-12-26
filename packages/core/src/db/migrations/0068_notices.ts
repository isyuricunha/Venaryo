import type { Migration } from './types.js';

// Additive only: existing accounts immediately see published notices. A receipt
// is created only on acknowledgment, not once per account when publishing.
const ddl = `
  CREATE TABLE venaryo_notices (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL, body TEXT NOT NULL,
    severity TEXT NOT NULL CHECK (severity IN ('info', 'warning', 'critical')),
    banner INTEGER NOT NULL CHECK (banner IN (0, 1)),
    target_kind TEXT, provider TEXT, provider_id TEXT, target_label TEXT,
    status TEXT NOT NULL CHECK (status IN ('draft', 'published', 'withdrawn')),
    revision INTEGER NOT NULL CHECK (revision > 0),
    starts_at BIGINT, expires_at BIGINT, published_at BIGINT,
    created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL,
    created_by TEXT NOT NULL, updated_by TEXT NOT NULL,
    CHECK (expires_at IS NULL OR starts_at IS NULL OR expires_at > starts_at),
    CHECK (status <> 'published' OR published_at IS NOT NULL),
    CHECK (
      (target_kind IS NULL AND provider IS NULL AND provider_id IS NULL AND target_label IS NULL)
      OR (target_kind IS NOT NULL AND target_kind IN ('movie','series') AND provider IS NOT NULL
        AND provider_id IS NOT NULL AND target_label IS NOT NULL AND banner = 0)
    )
  );
  CREATE INDEX idx_venaryo_notices_scope ON venaryo_notices
    (status, target_kind, provider, provider_id, published_at DESC, id);
  CREATE INDEX idx_venaryo_notices_admin ON venaryo_notices (updated_at DESC, id);
  CREATE TABLE venaryo_notice_reads (
    notice_id TEXT NOT NULL REFERENCES venaryo_notices(id) ON DELETE CASCADE,
    account_uuid TEXT NOT NULL REFERENCES users(uuid) ON DELETE CASCADE,
    profile_id TEXT NOT NULL, revision INTEGER NOT NULL, read_at BIGINT NOT NULL,
    PRIMARY KEY (notice_id, account_uuid, profile_id)
  );
  CREATE INDEX idx_venaryo_receipts_owner ON venaryo_notice_reads (account_uuid, profile_id);
`;

export const notices: Migration = {
  id: 68,
  name: 'venaryo_notices',
  up: { sqlite: ddl, postgres: ddl },
};
