import { createHash, randomUUID } from 'crypto';
import type { WebSocket } from 'ws';
import { sharedBackend, type ClientInfo } from '@aiostreams/core';

/** One signed-in client: a user on a device. */
export function clientKey(userId: string, deviceId: string): string {
  return `${userId}|${deviceId.toLowerCase()}`;
}

/**
 * Remote commands target an authenticated login on a device, not just a
 * caller-supplied DeviceId. OAuth handoffs can initially lack a device claim;
 * legacy tokens without a tracked login use their own non-reversible digest.
 */
export function remoteClientKey(
  userId: string,
  deviceId: string,
  token: string,
  claim: { d?: string; s?: string }
): string | undefined {
  const device = deviceId.toLowerCase();
  const signed = claim.d?.toLowerCase();
  if (
    !device ||
    device === 'unknown' ||
    device.length > 128 ||
    (signed && signed !== 'unknown' && signed !== device)
  )
    return undefined;
  const login = claim.s ?? createHash('sha256').update(token).digest('hex');
  return (
    'remote:' +
    createHash('sha256')
      .update(JSON.stringify([userId, device, login]))
      .digest('hex')
  );
}

/**
 * Opaque 32-hex Jellyfin session ID. Frame the fields before hashing so
 * different client-name/DeviceId boundaries cannot alias another device.
 * Older cached IDs are deliberately not accepted as aliases: clients discover
 * the current ID from Sessions, and a capabilities re-post replaces any old
 * login-bound record when the matching session socket reconnects.
 */
export function sessionIdOf(client: ClientInfo, userId: string): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        'jellyfin-session-v2',
        client.name,
        client.deviceId.toLowerCase(),
        userId,
      ])
    )
    .digest('hex')
    .slice(0, 32);
}

export function frame(MessageType: string, Data: unknown = null): string {
  return JSON.stringify({
    MessageType,
    MessageId: randomUUID().replace(/-/g, ''),
    Data,
  });
}

type Listener = (key: string) => void;

const sockets = new Map<string, Map<WebSocket, (text: Buffer) => void>>();
const online = new Set<Listener>();
const offline = new Set<Listener>();

export function addClientSocket(
  key: string,
  ws: WebSocket,
  send: (text: Buffer) => void
): void {
  let set = sockets.get(key);
  if (!set) {
    set = new Map();
    sockets.set(key, set);
    sharedBackend().presence.add(key);
    for (const listener of online) listener(key);
  }
  set.set(ws, send);
}

export function removeClientSocket(key: string, ws: WebSocket): void {
  const set = sockets.get(key);
  if (!set?.delete(ws) || set.size) return;
  sockets.delete(key);
  sharedBackend().presence.remove(key);
  for (const listener of offline) listener(key);
}

/** Calls `listener` when a client's first socket on this replica opens. */
export function onClientOnline(listener: Listener): () => void {
  online.add(listener);
  return () => void online.delete(listener);
}

/** Calls `listener` when a client's last socket on this replica closes. */
export function onClientOffline(listener: Listener): () => void {
  offline.add(listener);
  return () => void offline.delete(listener);
}

/** Pushes a whole message to every socket the client has here. */
export function sendFrameToClient(key: string, text: Buffer): void {
  const set = sockets.get(key);
  if (!set) return;
  for (const send of set.values()) send(text);
}
