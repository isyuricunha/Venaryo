import { storage } from '../storage';

/** The bundled app's interface has no access to the system browser's cookie. */
export type AppClient = 'android' | 'desktop';

const KEY = 'aiostreams-app-auth';
const TTL_MS = 10 * 60_000;
let generation = 0;

/** An explicit departure from Discord sign-in, not a page remount. */
export function cancelAppSignIn(): void {
  generation++;
  storage.remove(KEY);
}

interface Pending {
  verifier: string;
  base: string;
  at: number;
}

export function appClient(name: string): AppClient | null {
  if (name.startsWith('android')) return 'android';
  if (name.includes('desktop')) return 'desktop';
  return null;
}

function base64url(bytes: Uint8Array): string {
  let text = '';
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function appServerOrigin(address: string): string | null {
  try {
    const url = new URL(address);
    return (url.protocol === 'https:' || url.protocol === 'http:') &&
      !url.username &&
      !url.password
      ? url.origin
      : null;
  } catch {
    return null;
  }
}

export function discordSignInUrl(
  base: string,
  next: string,
  handoff?: { client: AppClient; challenge: string }
): string {
  const origin = appServerOrigin(base);
  if (!origin) throw new Error('Invalid sign-in server');
  const url = new URL('/api/v1/auth/discord/start', origin);
  url.searchParams.set('next', next);
  if (handoff) {
    url.searchParams.set('client', handoff.client);
    url.searchParams.set('code_challenge', handoff.challenge);
  }
  return url.href;
}

/**
 * Called only for an explicit sign-in. Merely rendering the login screen on
 * cold start must not replace the verifier for a callback already in flight.
 * The system browser only receives its S256 challenge (RFC 7636).
 */
export async function beginAppSignIn(
  base: string,
  next: string,
  client: AppClient,
  signal: AbortSignal
): Promise<string | null> {
  const origin = appServerOrigin(base);
  const api = globalThis.crypto;
  if (signal.aborted) return null;
  // Supersede the old callback synchronously, before the new digest resolves.
  cancelAppSignIn();
  const attempt = generation;
  if (!origin || !api?.subtle) throw new Error('App sign-in unavailable');
  const verifier = base64url(api.getRandomValues(new Uint8Array(32)));
  const digest = await api.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(verifier)
  );
  // A server change or an unmount before preparation finished cancels this click.
  if (signal.aborted || attempt !== generation) return null;
  const url = discordSignInUrl(origin, next, {
    client,
    challenge: base64url(new Uint8Array(digest)),
  });
  storage.set(KEY, {
    verifier,
    base: origin,
    at: Date.now(),
  } satisfies Pending);
  // Storage may be denied by the WebView. Never send the user to the browser
  // if our own app cannot finish the exchange on return.
  if (takeAppVerifier(origin) !== verifier)
    throw new Error('App sign-in unavailable');
  return url;
}

/** The verifier for this origin only, until the user starts over or it expires. */
export function takeAppVerifier(server: string): string | null {
  const pending = storage.get<Pending>(KEY);
  if (!pending || typeof pending.verifier !== 'string') return null;
  if (pending.base !== appServerOrigin(server)) return null;
  const age = Date.now() - pending.at;
  if (!(age >= 0 && age < TTL_MS)) {
    storage.remove(KEY);
    return null;
  }
  return pending.verifier;
}

/** Never consume a different attempt that started during a slower exchange. */
export function clearAppVerifier(server: string, verifier: string): boolean {
  if (takeAppVerifier(server) !== verifier) return false;
  cancelAppSignIn();
  return true;
}
