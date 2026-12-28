import type { Migration } from './types.js';

// Existing direct-media sessions are preserved. Unknown metadata is filled only
// after the corresponding authenticated viewer uses the device.
const columns = (ine: string) => `
  ALTER TABLE direct_media_sessions ADD COLUMN ${ine}profile_id TEXT;
  ALTER TABLE direct_media_sessions ADD COLUMN ${ine}created_at BIGINT;
  ALTER TABLE direct_media_sessions ADD COLUMN ${ine}last_used_at BIGINT;
  ALTER TABLE direct_media_sessions ADD COLUMN ${ine}device_name TEXT;
  ALTER TABLE direct_media_sessions ADD COLUMN ${ine}client_name TEXT;
  ALTER TABLE direct_media_sessions ADD COLUMN ${ine}client_version TEXT;
  CREATE INDEX IF NOT EXISTS idx_direct_media_sessions_viewer
    ON direct_media_sessions (uuid, profile_id, last_used_at);
`;

export const viewerSessions: Migration = {
  id: 75,
  name: 'viewer_sessions',
  up: { sqlite: columns(''), postgres: columns('IF NOT EXISTS ') },
};
