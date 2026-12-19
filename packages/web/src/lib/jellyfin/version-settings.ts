import { settings, useSetting } from '@/lib/settings';
import { useSession } from './session';
import type { AiostreamsUser } from './types';

/** Playback and its controls must agree, even before preference sync finishes. */
export function useVersionFlag(key: 'autoPlayFirst' | 'preloadVersions') {
  const { user } = useSession();
  const managed = (user as AiostreamsUser).aiostreams?.managedVersions;
  const [value, setValue] = useSetting(settings.playback[key]);
  return [
    managed?.[key] ?? value,
    (next: boolean) => {
      if (!managed) setValue(next);
    },
    !!managed,
  ] as const;
}
