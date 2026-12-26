import React from 'react';
import { appBridge } from './bridge';
import type { JellyfinClient } from '@/lib/jellyfin/client';

export const ownerOf = (client: JellyfinClient, id: string) =>
  JSON.stringify([client.base, id]);

export function stopDeviceNotices() {
  const bridge = appBridge();
  if (bridge?.deviceNotices)
    bridge.send({ type: 'device-notices', action: 'off' });
}

// Native storage is authoritative. Never resume another profile's worker.
export function useDeviceSession(client: JellyfinClient, id: string) {
  React.useEffect(() => {
    const bridge = appBridge();
    if (!bridge?.deviceNotices) return;
    const owner = ownerOf(client, id);
    bridge.send({ type: 'device-notices', action: 'sync', owner });
  }, [client, id]);
}
