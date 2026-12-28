import type { Migration } from './types.js';

// Add a delivery marker without rebuilding the legacy auth token table.
// Link-only invites use an empty token email (not a user mailbox).
const ddl = `ALTER TABLE auth_tokens ADD COLUMN delivery TEXT NOT NULL DEFAULT 'email'
  CHECK (delivery IN ('email', 'link'));`;

export const inviteDelivery: Migration = {
  id: 76,
  name: 'invite_delivery',
  up: { sqlite: ddl, postgres: ddl },
};
