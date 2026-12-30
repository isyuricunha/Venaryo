import { replaceEqualDeep } from '@tanstack/react-query';
import type { SessionInfoDto } from '@/lib/jellyfin/types';

/** Venaryo scopes the list on the server. Stock Jellyfin administrators can
 * see more than their own devices; never expose those extras here. */
export function scopedSessions(
  sessions: SessionInfoDto[],
  stock: boolean,
  userId: string | null | undefined,
  playbackDetails: boolean
): SessionInfoDto[] {
  const authorized = sessions.filter((session) =>
    Boolean(
      session.Id &&
      session.DeviceId &&
      session.UserId &&
      (!stock || (userId && session.UserId === userId))
    )
  );
  // An older native server can legitimately expose a connected device yet
  // misattribute its watch-state row. Project an allowlist before caching, so
  // hidden titles, source details, tracks, timeline and queues cannot leak.
  return playbackDetails
    ? authorized
    : authorized
        .filter((session) => session.SupportsRemoteControl === true)
        .map((session) => ({
          Id: session.Id,
          UserId: session.UserId,
          UserName: session.UserName,
          DeviceId: session.DeviceId,
          DeviceName: session.DeviceName,
          Client: session.Client,
          ApplicationVersion: session.ApplicationVersion,
          SupportsRemoteControl: true,
          SupportsMediaControl: false,
          PlayableMediaTypes: session.PlayableMediaTypes,
          SupportedCommands: [],
        }));
}

export function isCurrentDevice(
  session: SessionInfoDto,
  deviceId: string,
  userId: string | null | undefined
): boolean {
  return (
    !!userId &&
    session.UserId === userId &&
    session.DeviceId?.toLowerCase() === deviceId.toLowerCase()
  );
}

export function canSendToDevice(
  session: SessionInfoDto,
  ownDeviceId: string
): boolean {
  return Boolean(
    session.Id &&
    session.DeviceId &&
    session.SupportsRemoteControl &&
    session.DeviceId.toLowerCase() !== ownDeviceId.toLowerCase() &&
    session.PlayableMediaTypes?.includes('Video')
  );
}

export function deviceSessionScope(
  base: string,
  userId: string | null | undefined,
  deviceId: string
) {
  return JSON.stringify([base, userId, deviceId]);
}

export type Following = {
  id: string;
  itemId: string;
  at: number;
  scope: string;
};

/** Old unscoped selections and other accounts never reopen a controller. */
export function ownedFollowing(
  following: Following | null,
  scope: string
): Following | null {
  if (
    !following ||
    following.scope !== scope ||
    typeof following.id !== 'string' ||
    typeof following.itemId !== 'string' ||
    !Number.isFinite(following.at)
  )
    return null;
  return following;
}

export interface DeviceSnapshot {
  sessions: SessionInfoDto[];
  playbackDetails: boolean;
  proofGeneration?: number;
}
export const SAFE_EMPTY_DEVICE_SNAPSHOT: DeviceSnapshot = {
  sessions: [],
  playbackDetails: false,
};

// The QueryClient owns a generation per server/account/device. A rollback
// observed by any device query revokes every older in-flight proof in scope.
const proofGenerations = new WeakMap<object, Map<string, number>>();

function proofMap(owner: object) {
  let generations = proofGenerations.get(owner);
  if (!generations) {
    generations = new Map();
    proofGenerations.set(owner, generations);
  }
  return generations;
}

export function beginDeviceProof(owner: object, scope: string) {
  const generations = proofMap(owner);
  const generation = generations.get(scope) ?? 0;
  let revoked = false;
  return {
    generation,
    current: () => !revoked && (generations.get(scope) ?? 0) === generation,
    revoke: () => {
      if (revoked) return;
      revoked = true;
      generations.set(scope, (generations.get(scope) ?? 0) + 1);
    },
  };
}

/** Check again when consuming cached data: revocation may happen between an
 * async query's final check and the query library committing its result. */
export function currentDeviceSnapshot(
  owner: object,
  scope: string,
  snapshot: DeviceSnapshot | undefined
): DeviceSnapshot | undefined {
  if (
    snapshot?.playbackDetails &&
    snapshot.proofGeneration !== (proofMap(owner).get(scope) ?? 0)
  )
    return SAFE_EMPTY_DEVICE_SNAPSHOT;
  return snapshot;
}

/** TanStack calls structural sharing synchronously during cache commit. A
 * revocation between the async query's last guard and that commit must not
 * reinsert older detail into raw cache. Keep an already-current replacement. */
export function deviceSnapshotSharing(owner: object, scope: string) {
  return (oldData: unknown, newData: unknown): DeviceSnapshot | undefined => {
    const oldSnapshot = oldData as DeviceSnapshot | undefined;
    const nextSnapshot = newData as DeviceSnapshot | undefined;
    const current = currentDeviceSnapshot(owner, scope, nextSnapshot);
    if (current !== nextSnapshot)
      return (
        currentDeviceSnapshot(owner, scope, oldSnapshot) ??
        SAFE_EMPTY_DEVICE_SNAPSHOT
      );
    return replaceEqualDeep(oldSnapshot, current);
  };
}

function sessionList(value: unknown): SessionInfoDto[] | null {
  if (
    !Array.isArray(value) ||
    !value.every(
      (item) =>
        item &&
        typeof item === 'object' &&
        !Array.isArray(item) &&
        typeof item.Id === 'string' &&
        !!item.Id &&
        typeof item.DeviceId === 'string' &&
        !!item.DeviceId &&
        typeof item.UserId === 'string' &&
        !!item.UserId &&
        (item.PlayableMediaTypes == null ||
          Array.isArray(item.PlayableMediaTypes))
    )
  )
    return null;
  return value as SessionInfoDto[];
}

/** Only a supported, same-response envelope can attest to native playback
 * attribution. Server capabilities are discovery hints and may remain cached
 * across a rollback. Ordinary /Sessions always has the redacted fallback path. */
export async function loadDeviceSnapshot({
  preferProof,
  scoped,
  legacy,
  unavailable,
  clear,
  userId,
}: {
  preferProof: boolean;
  scoped(): Promise<unknown>;
  legacy(): Promise<unknown>;
  unavailable(error: unknown): boolean;
  clear(): void;
  userId: string | null | undefined;
}): Promise<DeviceSnapshot> {
  if (preferProof) {
    try {
      const proof = await scoped();
      if (
        proof &&
        typeof proof === 'object' &&
        'version' in proof &&
        proof.version === 1 &&
        'sessions' in proof
      ) {
        const sessions = sessionList(proof.sessions);
        if (sessions) {
          return {
            sessions: scopedSessions(sessions, false, userId, true),
            playbackDetails: true,
          };
        }
      }
    } catch (error) {
      clear();
      if (!unavailable(error)) throw error;
    }
  }

  // Revoke previous detail authority before awaiting the legacy network call.
  // On older endpoints even correct-looking UserIds do not prove attribution;
  // never keep old details while a fallback is in flight.
  clear();
  const sessions = sessionList(await legacy());
  if (!sessions) throw new Error('Invalid device session list');
  return {
    sessions: scopedSessions(sessions, true, userId, false),
    playbackDetails: false,
  };
}

/** A network cancellation/timeout after a POST is not proof of rejection. */
export const REMOTE_SEND_TIMEOUT_MS = 15_000;
export class RemoteSendUncertain extends Error {}
export function boundedRemoteSend<T>(
  send: (signal: AbortSignal) => Promise<T>,
  timeoutMs = REMOTE_SEND_TIMEOUT_MS
) {
  const controller = new AbortController();
  const { signal } = controller;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const promise = new Promise<T>((resolve, reject) => {
    const aborted = () => reject(new RemoteSendUncertain());
    signal.addEventListener('abort', aborted, { once: true });
    Promise.resolve()
      .then(() => {
        if (signal.aborted) throw new RemoteSendUncertain();
        return send(signal);
      })
      .then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', aborted));
  }).finally(() => clearTimeout(timer));
  return { promise, cancel: () => controller.abort() };
}
