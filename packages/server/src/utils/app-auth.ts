import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/*
 * One-time handoff from a browser sign-in to a bundled app.
 *
 * The Discord callback can only complete in a browser context on this origin,
 * while the apps run their interface from a local asset origin and never see
 * that cookie. The callback therefore mints a short-lived code and hands it
 * back through the `aiostreams://` scheme, which both apps already accept.
 *
 * A custom URI scheme can be claimed by another app, so the code alone proves
 * nothing: the app keeps a PKCE verifier that never leaves it, and the code is
 * useless without it (RFC 8252 §8.1, RFC 7636).
 */

export type AppClient = 'android' | 'desktop';

const CLIENT_LABEL: Record<AppClient, string> = {
  android: 'android',
  desktop: 'desktop',
};

/** How long an app has to redeem the code it was handed. */
const CODE_TTL_MS = 120_000;

/** S256 challenges are the base64url of a SHA-256 digest, always 43 characters. */
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;

/** Code verifiers are 43-128 unreserved characters (RFC 7636 §4.1). */
const VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;

interface PendingCode {
  uuid: string;
  encryptedPassword: string;
  alias?: string;
  challenge: string;
  client: AppClient;
  expires: number;
}

const pending = new Map<string, PendingCode>();

/** A ceiling, so abandoned sign-ins cannot grow the map without end. */
const MAX_PENDING = 1_000;

function sweep(now: number): void {
  for (const [code, entry] of pending) {
    if (entry.expires <= now) pending.delete(code);
  }
}

export function isAppClient(value: unknown): value is AppClient {
  return value === 'android' || value === 'desktop';
}

export function clientLabel(client: AppClient): string {
  return CLIENT_LABEL[client];
}

export function isPkceChallenge(value: unknown): value is string {
  return typeof value === 'string' && CHALLENGE.test(value);
}

export function isPkceVerifier(value: unknown): value is string {
  return typeof value === 'string' && VERIFIER.test(value);
}

/** Mints a code the app will redeem for a token. Never logged, never reused. */
export function issueAppCode(
  entry: Omit<PendingCode, 'expires'>
): string {
  const now = Date.now();
  sweep(now);
  while (pending.size >= MAX_PENDING) {
    const oldest = pending.keys().next().value;
    if (oldest === undefined) break;
    pending.delete(oldest);
  }
  const code = randomBytes(32).toString('hex');
  pending.set(code, { ...entry, expires: now + CODE_TTL_MS });
  return code;
}

/**
 * Redeems a code once, for a verifier that hashes to the challenge the app
 * registered before the sign-in started. Any mismatch consumes nothing.
 */
export function consumeAppCode(
  code: string,
  verifier: string
): Omit<PendingCode, 'expires'> | null {
  if (!isPkceVerifier(verifier)) return null;
  const now = Date.now();
  sweep(now);
  const entry = pending.get(code);
  if (!entry || entry.expires <= now) return null;
  const digest = createHash('sha256').update(verifier).digest('base64url');
  const expected = Buffer.from(entry.challenge);
  const actual = Buffer.from(digest);
  if (expected.length !== actual.length) return null;
  if (!timingSafeEqual(expected, actual)) return null;
  pending.delete(code);
  const { expires: _expires, ...rest } = entry;
  return rest;
}

/** Codes still waiting for an app; used by the health view and tests. */
export function pendingAppCodes(): number {
  sweep(Date.now());
  return pending.size;
}
