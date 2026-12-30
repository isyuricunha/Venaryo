import type { SessionInfoDto } from '@/lib/jellyfin/types';

/** Venaryo scopes the list on the server. Stock Jellyfin administrators can
 * see more than their own devices; never expose those extras here. */
export function scopedSessions(
  sessions: SessionInfoDto[],
  stock: boolean,
  userId: string | null | undefined
): SessionInfoDto[] {
  return sessions.filter((session) =>
    Boolean(
      session.Id &&
      session.DeviceId &&
      session.UserId &&
      (!stock || (userId && session.UserId === userId))
    )
  );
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
