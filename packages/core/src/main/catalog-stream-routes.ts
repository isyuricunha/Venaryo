import type { AIOStreamsContext } from './types.js';

export interface CatalogStreamTarget {
  type: string;
  videoId: string;
}
export interface CatalogWorkRequest {
  targets: readonly CatalogStreamTarget[];
  /** Primary streams were already provided by the authorized item's metadata. */
  skipPrimary?: boolean;
}
export interface CatalogProviderRoute {
  primary: boolean;
  targets: CatalogStreamTarget[];
}
type Context = Pick<AIOStreamsContext, 'supportedResources' | 'addons'>;
const standard =
  /^(?:tt\d+|(?:tmdb|tvdb|mal|kitsu|anilist|anidb):\d+)(?::\d+){0,2}$/;
const namespaceOf = (id: string) =>
  /^([a-zA-Z][a-zA-Z0-9_-]{0,47}):/.exec(id)?.[1] ??
  (/^tt\d+/.test(id) ? 'tt' : undefined);

export const MAX_CATALOG_STREAM_TARGETS = 12;

function eligible(ctx: Context, target: CatalogStreamTarget) {
  const ns = namespaceOf(target.videoId);
  if (!ns || target.videoId.length > 8192 || !target.type) return [];
  // A shared title's opaque origin descriptor can include private references.
  // Broad resources, partial namespace matches and ambiguous owners must not
  // receive it. Public IDs may be supported by several explicitly named addons.
  const instances = new Set(
    Object.entries(ctx.supportedResources).flatMap(([instance, resources]) =>
      resources.some(
        (r) =>
          r.name === 'stream' &&
          r.types.includes(target.type) &&
          r.idPrefixes?.some((p) => p === ns || p === ns + ':')
      )
        ? [instance]
        : []
    )
  );
  const owners = ctx.addons.filter(
    (a) => a.instanceId && instances.has(a.instanceId)
  );
  return !standard.test(target.videoId) && owners.length !== 1 ? [] : owners;
}

/** Bind each catalog alias to the configured handler for its exact namespace.
 * Legacy resolution and broad public-ID coverage of the primary stay intact. */
export function catalogProviderRoutes(
  ctx: Context,
  primary: CatalogStreamTarget,
  initial: readonly Context['addons'][number][],
  work: CatalogWorkRequest
) {
  const acceptedPrimary = work.skipPrimary
    ? []
    : standard.test(primary.videoId)
      ? [...initial]
      : eligible(ctx, primary);
  const primarySet = new Set(acceptedPrimary);
  const map = new Map<string, CatalogProviderRoute>();
  const seen = new Set([JSON.stringify([primary.type, primary.videoId])]);
  for (const target of work.targets.slice(0, MAX_CATALOG_STREAM_TARGETS)) {
    const key = JSON.stringify([target.type, target.videoId]);
    if (seen.has(key)) continue;
    seen.add(key);
    for (const owner of eligible(ctx, target)) {
      const instance = owner.instanceId!;
      const route: CatalogProviderRoute = map.get(instance) ?? {
        primary: primarySet.has(owner),
        targets: [],
      };
      route.targets.push(target);
      map.set(instance, route);
    }
  }
  const addons = ctx.addons.filter(
    (a) => primarySet.has(a) || (a.instanceId && map.has(a.instanceId))
  );
  return { addons, routes: map };
}

/** No addon-or-source-wide progress events are generated here. Each addon
 * remains one unit of discovery, even when it provides more than one edition. */
export async function readCatalogProviderVariants<T>(
  primary: CatalogStreamTarget,
  route: CatalogProviderRoute,
  read: (
    t: CatalogStreamTarget
  ) => Promise<{ streams: T[]; incomplete?: boolean }>
): Promise<{ streams: T[]; incomplete?: boolean }> {
  const targets = [...(route.primary ? [primary] : []), ...route.targets];
  const rows: (Awaited<ReturnType<typeof read>> | undefined)[] = [];
  let failed: { error: unknown } | undefined;
  let i = 0;
  async function worker() {
    while (i < targets.length) {
      const index = i++;
      try {
        rows[index] = await read(targets[index]);
      } catch (error) {
        failed ??= { error };
      }
    }
  }
  // At most two simultaneous reads per configured addon, with deterministic
  // output order. Keep every successful edition if a sibling fails.
  await Promise.all([worker(), worker()]);
  if (!rows.some(Boolean) && failed) throw failed.error;
  return {
    streams: rows.flatMap((row) => row?.streams ?? []),
    ...(failed || rows.some((row) => row?.incomplete)
      ? { incomplete: true }
      : {}),
  };
}
