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

/** The former viewerSessions flag only advertises login management, not safe
 * playback-history attribution. Old native builds list connected devices only. */
export function deviceListPolicy(
  info: { stock: boolean; scoped: boolean; native: boolean },
  purpose: 'activity' | 'remote'
) {
  return {
    connectedOnly: purpose === 'remote' || (!info.scoped && !info.stock),
    playbackDetails: info.scoped || info.stock,
    // Only native, server-authorized lists can include manageable local profiles.
    ownUserOnly: info.stock || !(info.scoped || info.native),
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
