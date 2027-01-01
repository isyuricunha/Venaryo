import { createHash } from 'node:crypto';
import {
  buildExtras,
  config,
  defaultVideoIdOf,
  isBrowsable,
  isLiveCatalog,
  type AIOStreams,
  type Catalog,
  type MetaPreview,
  type UserData,
} from '@aiostreams/core';

type Preset = NonNullable<UserData['presets']>[number];

const PUBLIC_KITSU_CATALOGS = new Set([
  'kitsu-anime-trending',
  'kitsu-anime-airing',
  'kitsu-anime-popular',
  'kitsu-anime-rating',
]);

const PUBLIC_ORIGINS = {
  cinemeta: 'https://v3-cinemeta.strem.io',
  'anime-kitsu': 'https://anime-kitsu.strem.fun',
} as const;

function usableOrigin(type: string) {
  if (type !== 'cinemeta' && type !== 'anime-kitsu') return undefined;
  const origin = PUBLIC_ORIGINS[type];
  const preset =
    type === 'cinemeta' ? config.presets.cinemeta : config.presets.animeKitsu;
  if (preset.url[0] !== origin) return undefined;
  if (
    config.bootstrap.baseUrl === origin ||
    Object.hasOwn(config.http.requestUrlMappings ?? {}, origin)
  )
    return undefined;
  // A deployment with altered transport remains eligible for explicit
  // opt-in. Do not assume an operator's proxy or header set is public.
  const host = new URL(origin).hostname;
  const matches = (pattern: string) =>
    pattern === '*' ||
    pattern === host ||
    (pattern.startsWith('*') && host.endsWith(pattern.slice(1)));
  if (
    config.http.addonProxy?.length ||
    Object.keys(config.http.hostnameUserAgentOverrides ?? {}).some(matches)
  )
    return undefined;
  return origin;
}

function compatible(data: UserData) {
  return (
    !data.proxy?.enabled &&
    !data.activeVariants?.length &&
    !data.autoVariants?.length &&
    !data.variants?.some((v) => v.enabled !== false) &&
    !data.profiles?.some((p) => p.variants?.length)
  );
}

function selectPublicPreset(preset: Preset): Preset | undefined {
  if (!preset.enabled || !/^[a-z0-9_-]{1,80}$/i.test(preset.instanceId))
    return undefined;
  const origin = usableOrigin(preset.type);
  if (
    !origin ||
    (preset.options.url !== undefined &&
      preset.options.url !== origin &&
      preset.options.url !== origin + '/')
  )
    return undefined;

  // Both vetted generators are keyless and use only the URL, label, timeout
  // and resource list. Never pass user-supplied headers, extra payloads or
  // unrelated preset fields to the automatic global engine.
  const resources = preset.options.resources;
  if (
    resources !== undefined &&
    (!Array.isArray(resources) ||
      resources.length > 2 ||
      resources.some((r) => r !== 'catalog' && r !== 'meta'))
  )
    return undefined;
  const timeout = preset.options.timeout;
  if (
    timeout !== undefined &&
    (typeof timeout !== 'number' || !Number.isFinite(timeout) || timeout <= 0)
  )
    return undefined;
  return {
    type: preset.type,
    enabled: true,
    instanceId: preset.instanceId,
    options: {
      ...(resources?.length && { resources }),
      ...(timeout !== undefined && { timeout }),
    },
  };
}

/** Automatic targets are limited to saved, enabled, context-free presets.
 * The scheduler proves account access and revisions before narrowing data.
 * An instance/parent ID is not proof of request equivalence. */
export function prepareGlobalWarmData(data: UserData): UserData | null {
  if (!compatible(data)) return null;
  const presets =
    data.presets?.flatMap((preset) => selectPublicPreset(preset) ?? []) ?? [];
  if (!presets.length) return null;
  const owned = new Set(presets.map((p) => p.instanceId));
  if (owned.size !== presets.length) return null;
  return {
    uuid: data.uuid,
    presets,
    // Keep the native exposure/order rules and type/genre adaptations.
    // Nothing else from the account is needed to build this engine.
    catalogModifications: data.catalogModifications,
    mergedCatalogs: data.mergedCatalogs,
    newCatalogsDisabled: data.newCatalogsDisabled,
    upstreamCatalogOrder: data.upstreamCatalogOrder,
    checkOwned: true,
    sortCriteria: { global: [] },
    formatter: { id: 'gdrive' },
  };
}

function opaqueKey(parts: unknown[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('base64url');
}

/** Equality of the vetted public request plan, not of users or access tokens.
 * The config has already been validated and inherited overrides applied. JSON
 * arrays keep the effective shelf order. Different order is a safe miss. */
export function globalWarmConfigScope(data: UserData): string | undefined {
  const safe = prepareGlobalWarmData(data);
  if (!safe) return undefined;
  return opaqueKey([
    'global-warm-v1',
    safe.presets?.map(({ type, instanceId, options }) => [
      type,
      instanceId,
      usableOrigin(type),
      options.resources,
      options.timeout,
    ]),
    safe.catalogModifications?.map((m) => [
      m.id,
      m.type,
      m.onlyOnDiscover === true,
      m.showOnHome === true,
      m.disableSearch === true,
      m.onlyOnSearch === true,
      m.enabled !== false,
      m.overrideType,
    ]),
    safe.mergedCatalogs?.map((m) => [
      m.id,
      m.type,
      m.catalogIds,
      m.enabled !== false,
    ]),
    safe.newCatalogsDisabled,
    safe.upstreamCatalogOrder,
  ]);
}

export interface PublicWarmSource {
  key: string;
  provider: keyof typeof PUBLIC_ORIGINS;
}

/** A second check on the resolved producer and the exact browsable source.
 * A different manifest, hidden/failed addon or catalog modification cannot
 * read a bucket just by knowing a parent's configuration or title name. */
export function publicWarmSource(
  engine: AIOStreams,
  catalog: Catalog
): PublicWarmSource | undefined {
  if (!isBrowsable(catalog) || isLiveCatalog(catalog)) return undefined;
  const dot = catalog.id.indexOf('.');
  if (dot <= 0) return undefined;
  const addon = engine.getAddon(catalog.id.slice(0, dot));
  const provider = addon?.preset.type;
  if (provider !== 'cinemeta' && provider !== 'anime-kitsu') return undefined;
  const origin = usableOrigin(provider);
  if (
    !origin ||
    !addon?.enabled ||
    addon.library ||
    addon.manifestUrl !== origin + '/manifest.json' ||
    Object.keys(addon.headers ?? {}).some(
      (h) => h.toLowerCase() !== 'user-agent'
    ) ||
    (addon.resources?.length && !addon.resources.includes('catalog'))
  )
    return undefined;
  const data = engine.getUserData();
  const preset = data.presets?.find((p) => p.instanceId === addon.preset.id);
  if (preset?.type !== provider || !selectPublicPreset(preset))
    return undefined;

  const modification = data.catalogModifications?.find(
    (m) =>
      m.id === catalog.id &&
      (m.type === catalog.type || m.overrideType === catalog.type)
  );
  const originalType = modification?.overrideType
    ? modification.type
    : catalog.type;
  const raw = engine.findAddonCatalog(originalType, catalog.id);
  if (!raw || isLiveCatalog(raw)) return undefined;
  if (
    provider === 'anime-kitsu' &&
    !PUBLIC_KITSU_CATALOGS.has(catalog.id.slice(dot + 1))
  )
    return undefined;

  // These built-in presets use native URL keys (no custom key override).
  // Include both raw and adapted extras: the native wrapper can default a
  // required genre through the raw manifest after buildExtras runs.
  return {
    provider,
    key: opaqueKey([
      provider,
      addon.manifestUrl,
      addon.headers,
      originalType,
      catalog.id,
      catalog.type,
      buildExtras(catalog, {}),
      raw.extra,
    ]),
  };
}

/** Cross-config rows retain only conventional public title identities and
 * display fields. Query/fragment poster URLs, private/opaque IDs and
 * arbitrary addon-provided identity hints are not copied into this index. */
export function publicWarmPreview(
  source: PublicWarmSource,
  item: MetaPreview
): MetaPreview | undefined {
  if (
    !/^(?:movie|series|anime)$/.test(item.type) ||
    !(source.provider === 'cinemeta'
      ? /^tt[0-9]{7,12}$/.test(item.id)
      : /^kitsu:[1-9][0-9]{0,9}$/.test(item.id)) ||
    item.collection ||
    defaultVideoIdOf(item)
  )
    return undefined;

  const poster =
    source.provider === 'cinemeta' &&
    ['small', 'medium', 'large'].some(
      (size) =>
        item.poster ===
        `https://images.metahub.space/poster/${size}/${item.id}/img`
    )
      ? item.poster
      : undefined;

  return {
    type: item.type,
    id: item.id,
    name: item.name,
    originalTitle: item.originalTitle,
    aliases: item.aliases,
    releaseInfo: item.releaseInfo,
    poster,
  };
}
