import type { Migration } from './types.js';

const ddl = `ALTER TABLE venaryo_notices ADD COLUMN notify_device INTEGER NOT NULL DEFAULT 0
  CHECK (notify_device IN (0, 1) AND (notify_device = 0 OR target_kind IS NULL));`;

export const deviceNotices: Migration = {
  id: 69,
  name: 'device_notices',
  up: { sqlite: ddl, postgres: ddl },
};
