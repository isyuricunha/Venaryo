import { discordRestriction } from './discord-membership.js';
import { config } from '@aiostreams/core';
export function sourceOwner(uuid: string, id: string) {
  return (
    id === '' &&
    !!config.mail.inheritFromUuid &&
    uuid.toLowerCase() === config.mail.inheritFromUuid.toLowerCase()
  );
}
export function viewerDenial(uuid: string, id: string) {
  if (sourceOwner(uuid, id)) return null;
  const key = uuid.toLowerCase();
  if (discordRestriction(key)) return 'blocked';
  const blocked = config.jellyfin.deniedViewers;
  if (blocked.includes(key) || blocked.includes(key + ':' + id))
    return 'blocked';
  return config.jellyfin.maintenance ? 'maintenance' : null;
}
