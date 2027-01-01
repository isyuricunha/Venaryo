import {
  AIOStreams,
  assertConfigAccessKey,
  buildExtras,
  CacheWarmBackoff,
  CacheWarmRun,
  config as appConfig,
  createLogger,
  exposedCatalogs,
  limitedCatalog,
  memoScope,
  warmCinemetaSuggestions,
  prepareCacheWarmConfig,
  profilesOf,
  resolveConfigAlias,
  resolveConfigAliasFresh,
  settingsStore,
  TaskManager,
  UserRepository,
  WatchStateRepository,
  type Catalog,
  type UserData,
} from '@aiostreams/core';
import {
  catalogWindow,
  pageTitles,
  roundRobinTitles,
  uniqueTitles,
  warmCatalogs,
  watchTitles,
  type WarmTitle,
} from './cache-warm-plan.js';

import { viewerDenial } from '../../viewer-policy.js';
import {
  approvedNoticeScope,
  globalWarmConfigScope,
  indexBudget,
  prepareGlobalWarmData,
  searchIndexScope,
  titleIndex,
} from './search-index.js';
import { CacheWarmSweep } from './cache-warm-sweep.js';
import { VerifiedPublicWarmQueue } from './cache-warm-pending.js';
import { publicWarmPreview, publicWarmSource } from './global-warm-scope.js';

const logger = createLogger('cache-warm');
const TASK_ID = 'venaryo-cache-warm';
const backoff = new CacheWarmBackoff();
const DISCOVERY_BUDGET_MS = 2000;
const MAX_OFFSETS = 512;
const GLOBAL_PERSONAL_PRESETS = new Set([
  'library',
  'stremio-gdrive',
  'stremthruStore',
  'dmm-cast',
  'aiostreams',
]);
type WarmScope = 'aliases' | 'global';
type WarmSelection = { uuid: string } | { alias: string };
type WarmTarget = {
  data: UserData;
  current: () => Promise<boolean>;
  key: string;
  revision: string;
  lane: 'public' | 'approved' | 'aliases';
  indexScope?: string;
  alias?: string;
  noticeScope?: string;
};

let aliasOffset = 0;
let publicFirst = true;
const sweep = new CacheWarmSweep<WarmTarget>();
const publicPending = new VerifiedPublicWarmQueue();
const offsets = new Map<string, { revision: string; offset: number }>();
let active:
  | {
      controller: AbortController;
      run: Promise<{ ok: boolean; message: string }>;
    }
  | undefined;

function saveOffset(target: WarmTarget, offset: number) {
  offsets.delete(target.key);
  offsets.set(target.key, { revision: target.revision, offset });
  if (offsets.size > MAX_OFFSETS) offsets.delete(offsets.keys().next().value!);
}

/**
 * Automatic targets use a credentialless metadata projection. Additional
 * named aliases are an operator opt-in for other native cache keys, never
 * proof that private pages belong in the shared search index.
 */
async function loadTarget(
  selection: WarmSelection,
  scope: WarmScope
): Promise<WarmTarget | null> {
  const alias = 'alias' in selection ? selection.alias : undefined;
  const resolveAlias =
    scope === 'global' ? resolveConfigAliasFresh : resolveConfigAlias;
  const approved = alias ? await resolveAlias(alias) : null;
  const uuid = 'uuid' in selection ? selection.uuid : approved?.uuid;
  const global = scope === 'global';
  if (!uuid || (global && viewerDenial(uuid, ''))) return null;
  const snapshot = await UserRepository.getCacheWarmConfig(
    uuid,
    approved?.encryptedPassword
  );
  if (!snapshot) return null;
  const { revision, parentUuid, parentRevision } = snapshot;
  const original = prepareCacheWarmConfig(snapshot.data);
  if (!original) return null;
  const current = async () => {
    const cfg = appConfig.resources.warm;
    if (
      !cfg.enabled ||
      cfg.scope !== scope ||
      !appConfig.jellyfin.enabled ||
      (global &&
        (viewerDenial(uuid, '') ||
          (parentUuid && viewerDenial(parentUuid, ''))))
    )
      return false;
    if (alias) {
      if (!cfg.aliases.includes(alias)) return false;
      const found = await resolveAlias(alias);
      if (
        !found ||
        found.uuid !== uuid ||
        found.encryptedPassword !== approved?.encryptedPassword
      )
        return false;
    }
    if (
      !(await UserRepository.isCacheWarmConfigCurrent(
        uuid,
        revision,
        parentUuid,
        parentRevision
      ))
    )
      return false;
    try {
      assertConfigAccessKey(original);
    } catch {
      return false;
    }
    return true;
  };
  if (!(await current())) return null;

  if (!alias) {
    const data = prepareGlobalWarmData(original);
    const indexScope = data && globalWarmConfigScope(data);
    if (!data || !indexScope) return null;
    return {
      data,
      current,
      key: `public:${indexScope}`,
      // The shared key already rotates with exact changes to the projection.
      revision: indexScope,
      lane: 'public',
      indexScope,
    };
  }

  const data: UserData = global
    ? {
        ...original,
        // Independently vetted public presets are owned by the auto lane.
        // Otherwise an approved alias could refresh their keys first and
        // indefinitely prevent the public lane from seeding its index.
        presets: (() => {
          const publishedPresets = new Set(
            prepareGlobalWarmData(original)?.presets?.map((p) => p.instanceId)
          );
          return original.presets?.filter(
            ({ instanceId, type, options }) =>
              !publishedPresets.has(instanceId) &&
              !GLOBAL_PERSONAL_PRESETS.has(type) &&
              !options.libraryAddon
          );
        })(),
      }
    : original;
  if (global && !data.presets?.some((preset) => preset.enabled)) return null;
  return {
    data,
    current,
    key: `${scope}:${global ? uuid : alias}`,
    revision: JSON.stringify([uuid, revision, parentUuid, parentRevision]),
    lane: global ? 'approved' : 'aliases',
    alias,
    noticeScope:
      global && approved
        ? approvedNoticeScope(
            uuid,
            approved.encryptedPassword,
            revision,
            parentUuid,
            parentRevision
          )
        : undefined,
    // Private/explicit aliases only retain their old user-scoped previews
    // in legacy aliases mode. Global index reads use only the public lane.
    indexScope: global
      ? undefined
      : await searchIndexScope(
          memoScope(data, revision),
          parentUuid,
          parentRevision
        ),
  };
}

async function nextAliasTarget(
  aliases: string[],
  scope: WarmScope,
  normal: boolean,
  stopped: () => boolean
): Promise<WarmTarget | null> {
  for (let i = 0; i < (normal ? 1 : aliases.length) && !stopped(); i++) {
    const alias = aliases[aliasOffset++ % aliases.length];
    if (!alias) return null;
    const target = await loadTarget({ alias }, scope).catch(() => null);
    if (target) return target;
  }
  return null;
}

async function priorityTitles(
  data: UserData,
  signal: AbortSignal
): Promise<WarmTitle[]> {
  const scopes = new Set<string>();
  const pages: WarmTitle[][] = [];
  // Never proactively disclose watch interests of hidden or locked profiles.
  const profiles = profilesOf(data).filter(
    (p) => !p.hidden && !p.lock && !p.variants?.length
  );
  const owner = profilesOf(data)[0];
  for (const profile of profiles.slice(0, 8)) {
    if (signal.aborted) break;
    if (profile.history === 'shared' && (owner.hidden || owner.lock)) continue;
    const persona = profile.history === 'shared' ? '' : profile.id;
    if (scopes.has(persona)) continue;
    scopes.add(persona);
    const scope = { uuid: data.uuid!, profile: persona };
    const resume = await WatchStateRepository.listResume(scope, 4);
    const favorites = (await WatchStateRepository.listFavorites(scope)).slice(
      0,
      4
    );
    const recent = await WatchStateRepository.listRecentSeries(scope, 4);
    pages.push(watchTitles([...resume, ...favorites, ...recent]));
  }
  return roundRobinTitles(pages);
}

async function run(
  signal: AbortSignal
): Promise<{ ok: boolean; message: string }> {
  const cfg = appConfig.resources.warm;
  const scope = cfg.scope;
  const aliases = [...new Set(cfg.aliases)];
  if (
    !cfg.enabled ||
    !appConfig.jellyfin.enabled ||
    (scope === 'aliases' && !aliases.length)
  )
    return {
      ok: true,
      message: 'cache warming is disabled or has no selected aliases',
    };
  if (scope === 'aliases') {
    sweep.reset();
    publicPending.clear();
    publicFirst = true;
  }
  const deadline = Date.now() + cfg.budgetSeconds * 1000;
  // SettingsStore atomically replaces its snapshot on reload, even when
  // values are restored to their previous contents. Identity (not a hash of
  // mutable values) fences every global request against A→B→A changes.
  const policy = settingsStore.current;
  if (scope === 'global') publicPending.usePolicy(policy);
  const policyCurrent = () =>
    scope === 'aliases' || settingsStore.current === policy;
  let warmRun: CacheWarmRun | undefined;
  try {
    const stopped = () =>
      signal.aborted || !policyCurrent() || Date.now() >= deadline;
    const nextApproved = () =>
      aliases.length
        ? nextAliasTarget(
            aliases,
            scope,
            scope === 'aliases' && cfg.profile === 'normal',
            stopped
          )
        : null;
    const nextPublic = () => {
      const scanDeadline = Math.min(deadline, Date.now() + DISCOVERY_BUDGET_MS);
      return sweep.next(
        (after, limit) => UserRepository.listCacheWarmConfigIds(after, limit),
        (uuid) => loadTarget({ uuid }, 'global').catch(() => null),
        () => stopped() || Date.now() >= scanDeadline
      );
    };
    let target: WarmTarget | null;
    if (scope === 'global') {
      const preferPublic = publicFirst;
      publicFirst = !publicFirst;
      // Preserve optional operator-authorized sources without doubling the
      // upstream budget or starving automatic discovery.
      target = preferPublic
        ? ((await nextPublic()) ?? (await nextApproved()))
        : ((await nextApproved()) ?? (await nextPublic()));
    } else {
      target = await nextApproved();
    }
    if (!target || stopped())
      return {
        ok: true,
        message:
          'selected configuration is unavailable or requires request-specific context',
      };
    const remaining = deadline - Date.now();
    if (remaining <= 0)
      return {
        ok: true,
        message: 'configuration load consumed the request budget',
      };
    const warm = (warmRun = new CacheWarmRun(
      cfg.maxRequests,
      remaining,
      cfg.refreshBeforeSeconds,
      cfg.requestTimeoutMs,
      backoff,
      signal,
      target.current,
      target.lane,
      policyCurrent
    ));
    const engine = await new AIOStreams(target.data, {
      path: 'jellyfin',
      skipFailedAddons: true,
      cacheWarm: warm,
    }).initialise();
    const catalogs = warmCatalogs(
      exposedCatalogs(engine),
      target.data,
      (type, id) => engine.findAddonCatalog(type, id)
    );
    const prior = offsets.get(target.key);
    const window = catalogWindow(
      catalogs,
      prior?.revision === target.revision ? prior.offset : 0,
      cfg.catalogsPerRun
    );
    const publicScope =
      target.lane === 'public' ? target.indexScope : undefined;
    const seen = new Set<string>();
    let metas = 0,
      pages = 0,
      next = window.start;
    const visitTitle = async (title: WarmTitle) => {
      const key = `${title.type}|${title.id}`;
      if (warm.done || metas >= cfg.metadataPerRun || seen.has(key)) return;
      if (
        target.lane === 'public' &&
        (!publicScope || !publicPending.take(publicScope, title))
      )
        return;
      if (!engine.canGetMeta(title.type, title.id)) return;
      seen.add(key);
      metas++;
      await limitedCatalog(
        target.data.uuid!,
        () => engine.warmMeta(title.type, title.id, warm),
        true,
        warm.signal
      );
    };
    const shelfTitles: WarmTitle[][] = [];
    const visitCatalog = async (catalog: Catalog) => {
      const refreshedBefore = warm.stats.refreshed;
      warm.lastVerifiedWriteExpiresAt = undefined;
      const source =
        target.lane === 'public'
          ? publicWarmSource(engine, catalog)
          : undefined;
      if (target.lane === 'public' && !source) return;
      const page = await limitedCatalog(
        target.data.uuid!,
        () =>
          engine.warmCatalog(
            catalog.type,
            catalog.id,
            buildExtras(catalog, {}),
            warm
          ),
        true,
        warm.signal
      );
      pages++;
      if (!page) return;
      const publicPage =
        source &&
        warm.stats.refreshed > refreshedBefore &&
        warm.lastVerifiedWriteExpiresAt !== undefined &&
        (await warm.authorized())
          ? page.slice(0, 500).flatMap((item) => {
              const safe = publicWarmPreview(source, item);
              // Preserve release recency for bounded metadata priority.
              return safe ? [{ ...safe, released: item.released }] : [];
            })
          : undefined;
      if (
        publicScope &&
        publicPage &&
        warm.lastVerifiedWriteExpiresAt !== undefined
      ) {
        const titles = pageTitles(publicPage, cfg.titlesPerCatalog);
        // Preserve verified candidates even if this catalog used the last
        // outbound request of the pass. Never recover IDs from old pages.
        publicPending.add(
          publicScope,
          titles.filter(({ type, id }) => !seen.has(`${type}|${id}`)),
          Math.min(Date.now() + 3600_000, warm.lastVerifiedWriteExpiresAt)
        );
        shelfTitles.push(titles);
      } else if (target.lane !== 'public') {
        shelfTitles.push(pageTitles(page, cfg.titlesPerCatalog));
      }

      const budget = indexBudget();
      if (!budget || !(await warm.authorized())) return;
      if (
        target.lane === 'public' &&
        target.indexScope &&
        publicPage &&
        warm.lastVerifiedWriteExpiresAt !== undefined
      ) {
        const expires = Math.min(
          Date.now() + 3600_000,
          warm.lastVerifiedWriteExpiresAt
        );
        if (expires > Date.now())
          titleIndex.addGlobal(
            target.indexScope,
            engine,
            catalog,
            publicPage,
            budget,
            expires
          );
      } else if (
        target.lane === 'approved' &&
        target.alias &&
        target.noticeScope &&
        warm.stats.refreshed > refreshedBefore &&
        warm.lastVerifiedWriteExpiresAt !== undefined
      ) {
        const expires = Math.min(
          Date.now() + 3600_000,
          warm.lastVerifiedWriteExpiresAt
        );
        if (expires > Date.now())
          titleIndex.addApprovedNotice(
            target.alias,
            target.noticeScope,
            engine,
            catalog,
            page,
            budget,
            expires
          );
      } else if (
        target.lane === 'aliases' &&
        target.indexScope &&
        target.alias
      ) {
        titleIndex.add(
          target.alias,
          target.indexScope,
          page,
          budget,
          Date.now() +
            Math.min(
              3600,
              Math.max(1, appConfig.resources.cache.catalog.ttl['*'] ?? 300)
            ) *
              1000
        );
      }
    };
    // A few foreground-relevant titles first; reserve the rest for shelves.
    if (scope === 'aliases' && cfg.includeWatchState && !warm.done) {
      const titles = await priorityTitles(target.data, warm.signal);
      for (const title of titles.slice(
        0,
        Math.min(8, Math.max(1, Math.floor(cfg.metadataPerRun / 4)))
      )) {
        if (warm.done || !(await target.current())) break;
        await visitTitle(title);
      }
    }
    // A bounded share of the next eligible pass is reserved for already
    // verified, unexpired metadata. At maxRequests=1 this ensures a page
    // refresh can be followed by its metadata instead of refreshing forever.
    if (publicScope) {
      const limit = Math.min(
        cfg.metadataPerRun,
        Math.max(1, Math.floor(cfg.maxRequests / 4))
      );
      for (const title of publicPending.peek(publicScope, limit)) {
        if (warm.done || !(await warm.authorized())) break;
        await visitTitle(title);
      }
    }
    for (const catalog of window.priority) {
      if (warm.done || !(await target.current())) break;
      await visitCatalog(catalog);
    }
    for (const catalog of window.rotating) {
      if (warm.done || !(await target.current())) break;
      await visitCatalog(catalog);
      next = (next + 1) % Math.max(1, window.tailLength);
      saveOffset(target, next);
    }
    for (const title of uniqueTitles(roundRobinTitles(shelfTitles))) {
      if (warm.done || metas >= cfg.metadataPerRun || !(await target.current()))
        break;
      await visitTitle(title);
    }
    const { requested, refreshed, reused, failed, skipped } = warm.stats;
    const message = `checked ${pages} catalog page(s), ${metas} title(s); ${requested} upstream requests, ${refreshed} refreshed, ${reused} reused, ${failed} failed, ${skipped} skipped`;
    logger.info(
      {
        scope,
        lane: target.lane,
        pages,
        metas,
        requested,
        refreshed,
        reused,
        failed,
        skipped,
        ...titleIndex.stats(),
      },
      'cache warm pass complete'
    );
    return { ok: true, message };
  } catch {
    // Never include aliases, credentials, addon URLs, titles or personal watch state in task logs.
    if (signal.aborted) return { ok: true, message: 'cache warming cancelled' };
    if (warmRun?.signal.aborted)
      return { ok: true, message: 'cache warming reached its request budget' };
    logger.warn('cache warm pass did not complete');
    return {
      ok: false,
      message: 'cache warming interrupted; will resume on next scheduled pass',
    };
  }
}

export function registerCacheWarmTask(): void {
  TaskManager.register({
    id: TASK_ID,
    label: 'Warm catalog and metadata caches',
    description:
      'Refreshes catalog pages and title metadata for eligible saved configurations or selected aliases. Uses native caches, a bounded serial budget and never fetches streams.',
    category: 'cache',
    kind: 'scheduled',
    intervalMs: appConfig.resources.warm.intervalSeconds * 1000,
    enabled: appConfig.resources.warm.enabled,
    destructive: false,
    multiReplica: appConfig.bootstrap.redisUri ? 'single' : 'all',
    run: async () => {
      const controller = new AbortController();
      const pending = run(controller.signal);
      active = { controller, run: pending };
      try {
        return await pending;
      } finally {
        if (active?.run === pending) active = undefined;
      }
    },
  });
}

export function startCacheWarmTask(): void {
  const { warm } = appConfig.resources;
  if (
    warm.enabled &&
    (warm.scope === 'global' || warm.aliases.length) &&
    warm.profile !== 'normal' &&
    appConfig.jellyfin.enabled &&
    appConfig.jellyfin.searchSuggestions === 'cinemeta'
  )
    void warmCinemetaSuggestions().catch(() => undefined);
  if (warm.enabled) void TaskManager.runNow(TASK_ID).catch(() => undefined);
}

export async function stopCacheWarmTask(): Promise<void> {
  const running = active;
  if (!running) return;
  running.controller.abort();
  // The native Redis driver or database may be shutting down. Bound the wait.
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      running.run,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, 5000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
