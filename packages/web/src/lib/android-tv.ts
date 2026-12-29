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

/** All artwork in a horizontal shelf shares its vertical visibility, instead
 * of measuring each poster's X position against an outer scroll root. */
export function sharedRowVisibility<T extends object>(
  observe: (
    target: T,
    root: T | null,
    onChange: (visible: boolean) => void
  ) => () => void
) {
  type Entry = {
    visible: boolean;
    listeners: Set<(visible: boolean) => void>;
    stop: () => void;
  };
  const rows = new WeakMap<T, Map<T | null, Entry>>();
  return (target: T, root: T | null, onChange: (visible: boolean) => void) => {
    let roots = rows.get(target);
    if (!roots) rows.set(target, (roots = new Map()));
    let entry = roots.get(root);
    if (!entry) {
      const created: Entry = {
        visible: false,
        listeners: new Set(),
        stop: () => undefined,
      };
      roots.set(root, created);
      created.stop = observe(target, root, (visible) => {
        created.visible = visible;
        for (const listener of created.listeners) listener(visible);
      });
      entry = created;
    }
    const active = entry;
    active.listeners.add(onChange);
    onChange(active.visible);
    return () => {
      active.listeners.delete(onChange);
      if (active.listeners.size || roots.get(root) !== active) return;
      active.stop();
      roots.delete(root);
      if (!roots.size) rows.delete(target);
    };
  };
}
