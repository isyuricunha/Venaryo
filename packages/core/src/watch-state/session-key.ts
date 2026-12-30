import { createHash } from 'node:crypto';

/** Framed device identity, including persona when watch history is shared.
 * Device IDs are case-insensitive, matching the Jellyfin remote-session ID.
 */
export function sessionKeyFor(
  client: {
    name?: string;
    deviceId?: string;
  },
  profile = ''
): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        'watch-session-v2',
        client.name ?? '',
        client.deviceId?.toLowerCase() ?? '',
        profile,
      ])
    )
    .digest('hex')
    .slice(0, 24);
}
