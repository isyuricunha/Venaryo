import { currentHost } from '@/lib/hosts';
import { storage } from '@/lib/storage';

/*
 * Discord sign-in from a bundled app.
 *
 * The app's interface runs from a local origin, so the browser sign-in can
 * never leave a cookie here. The callback hands back a one-time code through
 * `aiostreams://`, and the code only redeems with the verifier kept below:
 * the verifier never leaves this device, so another app claiming the scheme
 * cannot use the code it intercepts (RFC 8252 §8.1, RFC 7636).
 */

const KEY = 'aiostreams-app-auth';

/** A sign-in is short; a verifier kept longer only waits to be replayed. */
const TTL_MS = 10 * 60_000;

interface Pending {
  verifier: string;
  challenge: string;
  base: string;
  at: number;
}

/** The bundled app this page runs in, if any. */
export function appClient(): 'android' | 'desktop' | null {
  // The host a native player brings is named after it, not after the app, so
  // match the family rather than one exact name.
  const name = currentHost().name;
  if (name.startsWith('android')) return 'android';
  if (name.includes('desktop')) return 'desktop';
  return null;
}

function base64url(bytes: Uint8Array): string {
  let text = '';
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function origin(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return url.replace(/\/+$/, '');
  }
}

/**
 * Registers the verifier for a sign-in that finishes in the browser, and
 * returns what the server needs: which app, and the S256 challenge.
 */
export async function beginAppSignIn(
  base: string
): Promise<{ client: 'android' | 'desktop'; challenge: string } | null> {
  const client = appClient();
  if (!client || !globalThis.crypto?.subtle) return null;
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const verifier = base64url(bytes);
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(verifier)
  );
  const challenge = base64url(new Uint8Array(digest));
  storage.set(KEY, {
    verifier,
    challenge,
    base: origin(base),
    at: Date.now(),
  } satisfies Pending);
  return { client, challenge };
}

/** The verifier for the sign-in this link answers, if it is still fresh. */
export function takeAppVerifier(server: string): string | null {
  const pending = storage.get<Pending>(KEY);
  if (!pending || typeof pending.verifier !== 'string') return null;
  if (pending.base !== origin(server)) return null;
  if (!(Date.now() - pending.at < TTL_MS)) {
    storage.remove(KEY);
    return null;
  }
  // Kept until the exchange succeeds: a failed attempt must not burn it.
  return pending.verifier;
}

/** Forgets the verifier once the exchange has succeeded. */
export function clearAppVerifier(): void {
  storage.remove(KEY);
}
