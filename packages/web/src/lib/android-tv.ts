/** The dedicated Android TV APK opts in through protocol 2 before the web app loads.
 * A mobile APK on a TV and other TV hosts keep their existing behaviour. */
export interface AndroidTvBridge {
  protocol?: number;
  platform?: string;
  tvEdition?: boolean;
  lowMemory?: boolean;
}

const LOW = {
  artworkWidth: 1280,
  artworkRatio: 1,
  artworkQuality: 75,
  queryGcMs: 60_000,
  inactiveQueries: 64,
  diskCacheMb: 250,
  gridFirst: 12,
  rowMargin: 4,
  pageSize: 30,
  heroItems: 4,
} as const;

const STANDARD = {
  artworkWidth: 1600,
  artworkRatio: 1.25,
  artworkQuality: 82,
  queryGcMs: 120_000,
  inactiveQueries: 96,
  diskCacheMb: 500,
  gridFirst: 18,
  rowMargin: 6,
  pageSize: 40,
  heroItems: 6,
} as const;

/** Unknown device memory is conservatively treated as low. Artwork limits do
 * not influence media resolution, codec choice, subtitle selection or seeking. */
export function androidTvPolicy(bridge?: AndroidTvBridge) {
  if (
    bridge?.protocol !== 2 ||
    bridge.platform !== 'android' ||
    bridge.tvEdition !== true
  )
    return null;
  return bridge.lowMemory === false ? STANDARD : LOW;
}

export function tvPolicy() {
  return androidTvPolicy(
    typeof window === 'undefined' ? undefined : window.aiostreamsApp
  );
}

export const isAndroidTvEdition = (): boolean => tvPolicy() !== null;
