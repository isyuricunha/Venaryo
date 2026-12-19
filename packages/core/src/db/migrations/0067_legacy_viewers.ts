import { createDecipheriv, hkdfSync } from 'node:crypto';
import { z } from 'zod';
import type { Migration } from './types.js';
import type { DbDriver } from '../driver/types.js';
import { bootstrap } from '../../config/bootstrap.js';
import { encryptString } from '../../utils/crypto.js';
import { isAdminUser } from '../../utils/auth.js';

// Read the owner-bound v1 format used by the viewer branch, schema 63.
// Only mailbox addresses, never display names, lists, groups or headers.
const viewerMailbox = z
  .email()
  .max(254)
  .regex(/^[A-Za-z0-9._%+'-]+@[A-Za-z0-9.-]+$/);
const text = z.string().regex(/^[^\p{Cc}\p{Cs}\u2028\u2029]*$/u);
const smtp = z
  .strictObject({
    enabled: z.literal(true),
    host: z
      .string()
      .max(253)
      .regex(
        /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/i
      )
      .toLowerCase(),
    port: z.literal([25, 465, 587, 2525]),
    security: z.enum(['tls', 'starttls']),
    from: viewerMailbox,
    username: text.max(254).refine((s) => s === s.trim()),
    password: text.min(1).max(1024).optional(),
  })
  .refine((v) => v.port === 2525 || (v.port === 465) === (v.security === 'tls'))
  .refine((v) => v.password === undefined || !!v.username);

type Relay = z.infer<typeof smtp>;

// Dedicated key and authenticated owner binding. A copied row cannot turn
// another operator's SMTP credentials into a relay for the current session.
const key = () =>
  hkdfSync(
    'sha256',
    Buffer.from(bootstrap.secretKey, 'hex'),
    Buffer.alloc(0),
    'venaryo:viewer-smtp:v1',
    32
  );

function open(owner: string, sealed: string): Relay {
  const data = Buffer.from(sealed, 'base64url');
  const cipher = createDecipheriv(
    'aes-256-gcm',
    Buffer.from(key()),
    data.subarray(0, 12)
  );
  cipher.setAAD(Buffer.from(owner));
  cipher.setAuthTag(data.subarray(12, 28));
  const clear = Buffer.concat([
    cipher.update(data.subarray(28)),
    cipher.final(),
  ]);
  const result = smtp.safeParse(JSON.parse(clear.toString('utf8')));
  if (!result.success || !!result.data.username !== !!result.data.password)
    throw new Error('Invalid relay configuration');
  return result.data;
}

const ddl =
  'ALTER TABLE users ADD COLUMN legacy_disabled INTEGER NOT NULL DEFAULT 0;';

async function convert(tx: DbDriver) {
  const applied = await tx.query<{ id: number; name: string }>(
    'SELECT id, name FROM _migrations WHERE id IN (61, 63)'
  );
  if (
    applied.some(
      (row) => Number(row.id) === 61 && row.name === 'viewer_accounts'
    )
  ) {
    await tx.exec(
      'UPDATE users SET legacy_disabled = 1 WHERE uuid IN (SELECT uuid FROM viewer_accounts WHERE enabled = 0)'
    );
    await tx.exec(
      'DELETE FROM direct_media_sessions WHERE uuid IN (SELECT uuid FROM users WHERE legacy_disabled = 1)'
    );
  }
  if (
    !applied.some((row) => Number(row.id) === 63 && row.name === 'viewer_smtp')
  )
    return;
  // A single operator can safely carry a private relay into instance settings.
  // Never mix credentials with an existing destination or another operator.
  if (
    await tx.maybeOne(
      "SELECT key FROM settings WHERE key LIKE 'mail.%' AND key NOT IN ('mail.inheritFromUuid','mail.inviteTtlHours','mail.resetTtlHours') LIMIT 1"
    )
  )
    return;
  const rows = await tx.query<{ owner: string; sealed_config: string }>(
    'SELECT owner, sealed_config FROM viewer_smtp LIMIT 2'
  );
  if (!rows.length) return;
  const [row] = rows;
  const admins = [...(bootstrap.auth?.keys() ?? [])].filter(isAdminUser);
  if (rows.length !== 1 || admins.length !== 1 || admins[0] !== row.owner)
    throw new Error(
      'Legacy SMTP requires explicit owner selection before import'
    );
  const relay = open(row.owner, row.sealed_config);
  const settings: Record<string, unknown> = {
    enabled: true,
    host: relay.host,
    port: relay.port,
    secure: relay.security === 'tls',
    username: relay.username,
    fromAddress: relay.from,
  };
  if (relay.password) {
    const secret = encryptString(relay.password);
    if (!secret.success) throw new Error('Cannot seal SMTP password');
    // The mail API stores a sealed string inside the secret settings envelope.
    const envelope = encryptString(JSON.stringify(secret.data));
    if (!envelope.success) throw new Error('Cannot seal SMTP setting');
    settings.password = { __enc: envelope.data };
  }
  for (const [name, value] of Object.entries(settings)) {
    await tx.exec(
      'INSERT INTO settings (key,value,updated_by) VALUES (?,?,?)',
      ['mail.' + name, JSON.stringify(value), row.owner]
    );
  }
  await tx.exec('UPDATE settings_version SET version=version+1 WHERE id=1');
}

export const legacyViewers: Migration = {
  id: 67,
  name: 'legacy_viewers',
  up: { sqlite: ddl, postgres: ddl },
  convert,
};
