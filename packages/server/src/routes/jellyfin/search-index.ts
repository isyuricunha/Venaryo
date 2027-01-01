import { setImmediate as yieldToRequests } from 'node:timers/promises';
import {
  config,
  defaultVideoIdOf,
  exposedCatalogs,
  providerIdsFrom,
  canonicalNoticeTarget,
  catalogSearchLabels,
  catalogSearchRanker,
  rankCatalogSearch,
  type CatalogSearchLabels,
  type NoticeTarget,
  UserRepository,
  type MetaPreview,
  type AIOStreams,
  type Catalog,
} from '@aiostreams/core';
import { warmCatalogs, warmTitle } from './cache-warm-plan.js';
import {
  globalWarmConfigScope,
  publicWarmPreview,
  publicWarmSource,
} from './global-warm-scope.js';
import {
  approvedNoticeCatalog,
  approvedNoticePreview,
  currentApprovedNoticeScope,
} from './approved-notice-scope.js';
export { approvedNoticeScope } from './approved-notice-scope.js';

export {
  globalWarmConfigScope,
  prepareGlobalWarmData,
} from './global-warm-scope.js';

// Provisional results are optional. Leave CPU to live results, especially
// with the maximum per-process cache size and fast typing.
const WARM_RESULTS = 96;
const WARM_FULL_MATCHES = 768;
const WARM_SLICE_MS = 3;
const WARM_DEADLINE_MS = 30;

function normalize(value: string) {
  return value
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

interface Entry {
  scope: string;
  alias?: string;
  source?: string;
  noticeOnly?: true;
  expires: number;
  bytes: number;
  text: string;
  searchLabels: CatalogSearchLabels;
  title: MetaPreview;
}

function noticeWords(term: string) {
  return term.trim().length < 2 || term.length > 128
    ? []
    : normalize(term).split(' ').filter(Boolean).slice(0, 12);
}

function noticeTextMatches(entry: Entry, words: string[]) {
  return words.every(
    (word) => entry.text.startsWith(word) || entry.text.includes(' ' + word)
  );
}

/** Only small display fields from opted-in shelves. No user searches, streams,
 * watch history, addon settings or complete catalog responses are indexed. */
export class SearchIndex {
  private entries = new Map<string, Entry>();
  private bytes = 0;

  stats() {
    return { indexedTitles: this.entries.size, indexBytes: this.bytes };
  }

  trim(max: number) {
    while (this.bytes > max && this.entries.size) {
      const [key, entry] = this.entries.entries().next().value!;
      this.bytes -= entry.bytes;
      this.entries.delete(key);
    }
  }

  add(
    alias: string,
    scope: string,
    items: readonly MetaPreview[],
    max: number,
    expires: number
  ) {
    this.addEntries({ alias, scope }, items, max, expires);
  }

  addGlobal(
    scope: string,
    engine: AIOStreams,
    catalog: Catalog,
    items: readonly MetaPreview[],
    max: number,
    expires: number
  ) {
    if (!max || globalWarmConfigScope(engine.getUserData()) !== scope) return;
    const source = publicWarmSource(engine, catalog);
    if (!source) return;
    this.addEntries(
      { scope, source: source.key },
      items
        .slice(0, 500)
        .flatMap((item) => publicWarmPreview(source, item) ?? []),
      max,
      // Only the verified automatic refresh lane calls this method, with
      // expiry bounded by the native persistence result.
      expires
    );
  }

  addApprovedNotice(
    alias: string,
    scope: string,
    engine: AIOStreams,
    catalog: Catalog,
    items: readonly MetaPreview[],
    max: number,
    expires: number
  ) {
    if (
      !max ||
      config.resources.warm.scope !== 'global' ||
      !config.resources.warm.aliases.includes(alias) ||
      !approvedNoticeCatalog(engine, catalog)
    )
      return;
    this.addEntries(
      { alias, scope, noticeOnly: true },
      items.slice(0, 500).flatMap((item) => approvedNoticePreview(item) ?? []),
      max,
      expires
    );
  }

  private addEntries(
    owner: Pick<Entry, 'alias' | 'scope' | 'source' | 'noticeOnly'>,
    items: readonly MetaPreview[],
    max: number,
    expires: number
  ) {
    this.trim(max);
    if (!max || !Number.isFinite(expires) || expires <= Date.now()) return;
    expires = Math.min(expires, Date.now() + 60 * 60_000);
    for (const item of items.slice(0, 500)) {
      if (
        !warmTitle(item) ||
        !item.name ||
        item.collection ||
        defaultVideoIdOf(item)
      )
        continue;
      const title: MetaPreview = {
        type: item.type,
        id: item.id,
        name: item.name.slice(0, 256),
        poster:
          item.poster && item.poster.length <= 2048 ? item.poster : undefined,
        releaseInfo: String(item.releaseInfo ?? '').slice(0, 16),
      };
      // Keep the same public identity hints on provisional and final cards.
      // Never retain arbitrary addon fields or URLs from a provider map.
      const ids: Record<string, string> = {};
      for (const [provider, value] of Object.entries(providerIdsFrom(item))) {
        if (!/^(?:tt)?[0-9]{1,18}$/.test(value)) continue;
        ids[provider === 'MyAnimeList' ? 'mal' : provider.toLowerCase()] =
          value;
      }
      if (Object.keys(ids).length) title.ids = ids;
      const original =
        typeof item.originalTitle === 'string'
          ? item.originalTitle.slice(0, 256)
          : '';
      const text = normalize(
        [title.name, original, title.releaseInfo].join(' ')
      );
      const searchLabels = catalogSearchLabels({
        ...title,
        originalTitle: original,
        aliases: item.aliases,
      });
      const key = JSON.stringify([
        owner.scope,
        owner.alias ?? '',
        owner.source ?? '',
        owner.noticeOnly === true,
        title.type,
        title.id,
      ]);
      const labelBytes =
        2 * searchLabels.labels.join(' ').length +
        8 * searchLabels.labels.length +
        2 * ((searchLabels.year?.length ?? 0) + (searchLabels.id?.length ?? 0));
      const bytes =
        512 +
        2 * (key.length + text.length + JSON.stringify(title).length) +
        labelBytes;
      if (bytes > max) continue;
      const old = this.entries.get(key);
      if (old) {
        this.entries.delete(key);
        this.bytes -= old.bytes;
      }
      this.entries.set(key, {
        ...owner,
        expires,
        text,
        searchLabels,
        title,
        bytes,
      });
      this.bytes += bytes;
      this.trim(max);
    }
  }

  /** The admin picker uses only opted-in shelf metadata. It never fetches a
   * provider, enumerates accounts or exposes their credentials/watch data. */
  noticeTargets(term: string, aliases: readonly string[], now = Date.now()) {
    const allowed = new Set(aliases);
    return this.pickNotices(
      term,
      (entry) => !entry.noticeOnly && !!entry.alias && allowed.has(entry.alias),
      now
    );
  }

  async approvedNoticeTargets(term: string, aliases: readonly string[]) {
    const words = noticeWords(term);
    if (!words.length) return [];
    const allowed = new Set(aliases);
    const candidates = new Set<string>();
    for (const entry of this.entries.values()) {
      if (
        entry.noticeOnly &&
        entry.alias &&
        allowed.has(entry.alias) &&
        entry.expires > Date.now() &&
        noticeTextMatches(entry, words)
      )
        candidates.add(entry.alias);
      // Keep local DB work bounded even for a deliberately huge alias list.
      if (candidates.size >= 25) break;
    }
    const bindings = new Map<string, string>();
    for (const alias of candidates) {
      const scope = await currentApprovedNoticeScope(alias).catch(
        () => undefined
      );
      if (scope) bindings.set(alias, scope);
    }
    if (
      !config.resources.warm.enabled ||
      config.resources.warm.scope !== 'global' ||
      config.resources.warm.profile === 'normal' ||
      !config.resources.warm.indexMiB
    )
      return [];
    const selected = new Set(config.resources.warm.aliases);
    return this.pickNotices(
      term,
      (entry) =>
        entry.noticeOnly === true &&
        !!entry.alias &&
        selected.has(entry.alias) &&
        bindings.get(entry.alias) === entry.scope,
      Date.now()
    );
  }

  private pickNotices(
    term: string,
    allowed: (entry: Entry) => boolean,
    now: number
  ) {
    const words = noticeWords(term);
    if (!words.length) return [];
    const matches: (NoticeTarget & { year?: number })[] = [];
    const seen = new Set<string>();
    for (const entry of this.entries.values()) {
      if (
        entry.expires <= now ||
        !allowed(entry) ||
        !noticeTextMatches(entry, words)
      )
        continue;
      const meta = entry.title;
      // Some "anime" shelves contain both films and series without a type
      // discriminator. Do not suggest a guessed kind: use the typed ID fallback.
      if ((meta.type !== 'movie' && meta.type !== 'series') || !meta.name)
        continue;
      const target = canonicalNoticeTarget({
        k: meta.type,
        t: meta.type,
        i: meta.id,
      });
      if (!target) continue;
      const key = [target.kind, target.provider, target.id].join(':');
      if (seen.has(key)) continue;
      const year = String(meta.releaseInfo ?? '').match(
        /\b(18[0-9]{2}|19[0-9]{2}|20[0-9]{2})\b/
      );
      const label = meta.name.trim().slice(0, 180);
      if (!label) continue;
      matches.push({
        ...target,
        label,
        ...(year ? { year: Number(year[1]) } : {}),
      });
      seen.add(key);
      if (matches.length >= 25) break;
    }
    return matches;
  }

  find(
    scope: string,
    term: string,
    aliases: readonly string[],
    max: number,
    now = Date.now(),
    isCurrent = () => true
  ) {
    const allowed = new Set(aliases);
    return this.findEntries(
      scope,
      term,
      (entry) => !entry.noticeOnly && !!entry.alias && allowed.has(entry.alias),
      max,
      now,
      isCurrent
    );
  }

  findGlobal(
    scope: string,
    engine: AIOStreams,
    term: string,
    max: number,
    now = Date.now(),
    isCurrent = () => true
  ) {
    if (
      !this.entries.size ||
      !isCurrent() ||
      globalWarmConfigScope(engine.getUserData()) !== scope
    )
      return Promise.resolve([]);
    const http = config.http;
    const presets = config.presets;
    const current = () =>
      isCurrent() && config.http === http && config.presets === presets;
    const catalogs = warmCatalogs(
      exposedCatalogs(engine),
      engine.getUserData(),
      (type, id) => engine.findAddonCatalog(type, id)
    );
    const sources = new Set<string>();
    for (const catalog of catalogs.slice(0, 500)) {
      const source = publicWarmSource(engine, catalog);
      if (source) sources.add(source.key);
    }
    if (!sources.size) return Promise.resolve([]);
    return this.findEntries(
      scope,
      term,
      (entry) =>
        !entry.noticeOnly && !!entry.source && sources.has(entry.source),
      max,
      now,
      current
    );
  }

  private async findEntries(
    scope: string,
    term: string,
    allowed: (entry: Entry) => boolean,
    max: number,
    now: number,
    isCurrent: () => boolean
  ) {
    this.trim(max);
    const rank = catalogSearchRanker(term);
    if (!rank || !isCurrent()) return [];
    const deadline = performance.now() + WARM_DEADLINE_MS;
    let yieldAt = performance.now() + WARM_SLICE_MS;
    let left = this.entries.size;
    let inspected = 0;
    let sampled = 0;
    const counts = new Map<number, number>();
    const matches = new Map<
      string,
      { key: string; entry: Entry; score: number }
    >();
    for (const [key, entry] of this.entries) {
      if (!left--) break;
      if (++inspected % 64 === 0 && performance.now() >= yieldAt) {
        if (!isCurrent()) return [];
        if (performance.now() >= deadline) break;
        await yieldToRequests();
        if (!isCurrent()) return [];
        if (performance.now() >= deadline) break;
        yieldAt = performance.now() + WARM_SLICE_MS;
        // The warmer can refresh this key while a search yields. Never remove
        // a fresh replacement (or subtract an old entry's bytes a second time).
        if (this.entries.get(key) !== entry) continue;
      }
      if (entry.expires <= now) {
        this.bytes -= entry.bytes;
        this.entries.delete(key);
        continue;
      }
      if (entry.scope !== scope || !allowed(entry)) continue;
      const identity = `${entry.title.type}|${entry.title.id}`;
      // Weak matches already have a representative sample; cheaply check
      // exact labels/IDs beyond it without doing fuzzy work for the whole index.
      const score = rank(entry.searchLabels, sampled++ >= WARM_FULL_MATCHES);
      const count = counts.get(score) ?? 0;
      const prior = matches.get(identity);
      if (score && count < WARM_RESULTS && (!prior || score > prior.score)) {
        if (prior) counts.set(prior.score, (counts.get(prior.score) ?? 1) - 1);
        counts.set(score, count + 1);
        matches.set(identity, { key, entry, score });
      }
    }
    if (!isCurrent()) return [];
    return rankCatalogSearch(
      [...matches.values()].filter(
        ({ key, entry }) => this.entries.get(key) === entry
      ),
      ({ score }) => score,
      WARM_RESULTS
    ).map(({ entry }) => entry.title);
  }
}

// Saving a parent does not rotate its children's revisions. Bind provisional
// results to both and fail open to the regular search if the parent disappears.
export async function searchIndexScope(
  scope: string,
  parentUuid?: string,
  knownRevision?: string | null
) {
  if (!parentUuid) return scope;
  const revision =
    knownRevision ??
    (await UserRepository.getConfigRevision(parentUuid).catch(() => null));
  return revision ? JSON.stringify([scope, parentUuid, revision]) : undefined;
}

export const titleIndex = new SearchIndex();
export function indexBudget() {
  const warm = config.resources.warm;
  const budget =
    warm.enabled &&
    warm.profile !== 'normal' &&
    (warm.scope === 'global' || warm.aliases.length)
      ? warm.indexMiB * 1024 ** 2
      : 0;
  titleIndex.trim(budget);
  return budget;
}
