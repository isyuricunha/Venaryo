import { createHmac, timingSafeEqual } from 'node:crypto';

const hex = /^[a-f0-9]{64}$/;
const lifetimeMs = 4 * 60 * 60 * 1000;

export interface DownloadScopeIdentity {
  uuid: string;
  userId: string;
  itemId: string;
  configurationRevision?: string;
}

function mac(
  secret: string,
  identity: DownloadScopeIdentity,
  scope: string,
  expiry: string,
  sourceId: string,
  key: string
): string {
  return createHmac('sha256', secret)
    .update(
      JSON.stringify([
        'venaryo-download-scope-v1',
        identity.uuid,
        identity.userId,
        identity.itemId,
        identity.configurationRevision,
        scope,
        expiry,
        sourceId,
        key,
      ])
    )
    .digest('hex');
}

/** A scope is not authorization. Authentication, current configuration and
 * the exact existing descriptor HMAC are all still required. */
export function issueDownloadScope(
  secret: string,
  identity: DownloadScopeIdentity,
  scope: string,
  memoCreatedAt: number,
  sourceId: string,
  key: string,
  now = Date.now()
): string | undefined {
  const expires = memoCreatedAt + lifetimeMs;
  if (
    !identity.configurationRevision ||
    !hex.test(scope) ||
    !hex.test(key) ||
    !Number.isSafeInteger(expires) ||
    expires <= now ||
    expires > now + lifetimeMs
  )
    return undefined;
  const expiry = String(expires);
  return [
    'v1',
    scope,
    expiry,
    mac(secret, identity, scope, expiry, sourceId, key),
  ].join('.');
}

export function verifyDownloadScope(
  secret: string,
  identity: DownloadScopeIdentity,
  ticket: string,
  sourceId: string,
  key: string,
  now = Date.now()
): string | undefined {
  if (!identity.configurationRevision || !hex.test(key) || ticket.length > 160)
    return undefined;
  const parts = /^v1\.([a-f0-9]{64})\.([1-9][0-9]{0,15})\.([a-f0-9]{64})$/.exec(
    ticket
  );
  if (!parts) return undefined;
  const [, scope, expiry, signature] = parts;
  const expires = Number(expiry);
  if (
    !Number.isSafeInteger(expires) ||
    expires <= now ||
    expires > now + lifetimeMs
  )
    return undefined;
  const expected = mac(secret, identity, scope, expiry, sourceId, key);
  return timingSafeEqual(
    Buffer.from(signature, 'hex'),
    Buffer.from(expected, 'hex')
  )
    ? scope
    : undefined;
}
