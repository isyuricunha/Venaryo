import {
  decodeItemId,
  encodeItemId,
  watchRowsFor,
  itemKeyFor,
  type ContentRef,
  type WatchStateRow,
  type ContentDescriptor,
} from '@aiostreams/core';
import type { JellyfinRequestContext } from './context.js';
import { contentRefOf } from './items.js';
import { catalogStateAliases } from './resolve.js';

/** Presentation/owned-state identity only. Never substitute these IDs into
 * source grants, playback memos or an existing offline download. */
export interface PersonalItemGroup {
  primary: string;
  ids: readonly string[];
}

const cache = new WeakMap<
  JellyfinRequestContext,
  Map<string, Promise<PersonalItemGroup>>
>();
const exact = (id: string): PersonalItemGroup => ({ primary: id, ids: [id] });

export async function personalGroup(
  ctx: JellyfinRequestContext,
  id: string
): Promise<PersonalItemGroup> {
  if (!/^[a-f0-9]{32}$/.test(id) || typeof ctx.scope !== 'function')
    return exact(id);
  let items = cache.get(ctx);
  if (!items) cache.set(ctx, (items = new Map()));
  const cached = items.get(id);
  if (cached) return cached;
  const p = (async () => {
    const parsed = await decodeItemId(id);
    if (parsed?.kind !== 'descriptor') return exact(id);
    const d = parsed.descriptor;
    if (
      d.k !== 'movie' &&
      d.k !== 'series' &&
      d.k !== 'season' &&
      d.k !== 'episode'
    )
      return exact(id);
    const work = await catalogStateAliases(ctx, d);
    if (
      !work ||
      work.representative.k !== d.k ||
      work.aliases.some((a: ContentDescriptor) => a.k !== d.k)
    )
      return exact(id);
    const primary = encodeItemId(work.representative);
    const ids = [
      ...new Set([
        primary,
        ...work.aliases.map((alias: ContentDescriptor) => encodeItemId(alias)),
      ]),
    ];
    if (!ids.includes(id) || ids.length > 64) return exact(id);
    return { primary, ids };
  })().catch(() => exact(id));
  if (items.size < 4096) items.set(id, p);
  return p;
}

export async function personalGroups(
  ctx: JellyfinRequestContext,
  ids: readonly string[]
): Promise<Map<string, PersonalItemGroup>> {
  const unique = [...new Set(ids)];
  const out = new Map<string, PersonalItemGroup>();
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(4, unique.length) }, async () => {
      for (let i = next++; i < unique.length; i = next++) {
        const id = unique[i];
        out.set(id, await personalGroup(ctx, id));
      }
    })
  );
  return out;
}

/** Preserve original order and concrete item IDs for old native clients. The
 * display key selects only which existing item stands for the group. */
export function groupedPersonalIds(
  ids: readonly string[],
  groups: ReadonlyMap<string, PersonalItemGroup>
): string[][] {
  const ordered = new Map<string, string[]>();
  for (const id of ids) {
    const key = groups.get(id)?.primary ?? id;
    let group = ordered.get(key);
    if (!group) ordered.set(key, (group = []));
    if (!group.includes(id)) group.push(id);
  }
  return [...ordered.values()];
}

// Expand lookup keys; never overwrite an existing row, ticket or session. A new
// coordinate alone is not a video ID; all siblings come from resolved metadata.
function descriptorForRef(r: ContentRef): ContentDescriptor | undefined {
  const base = { t: r.type, i: r.baseId };
  if (r.kind === 'series') return { k: 'series', ...base };
  if (r.kind === 'movie' && (!r.videoId || r.videoId === r.baseId))
    return { k: 'movie', ...base };
  if (r.kind === 'season' && r.season != null)
    return { k: 'season', ...base, s: r.season };
  if (
    r.kind === 'episode' &&
    r.videoId &&
    r.season != null &&
    r.episode != null
  )
    return { k: 'episode', ...base, s: r.season, e: r.episode, v: r.videoId };
}

export async function personalWatchRows(
  ctx: JellyfinRequestContext,
  refs: ContentRef[]
): Promise<Map<string, WatchStateRow>> {
  if (!refs.length) return new Map();
  if (typeof ctx.scope !== 'function') return watchRowsFor(ctx.watch, refs);
  const own = new Map(refs.map((r) => [itemKeyFor(r), r]));
  const aliases = new Map<string, string[]>();
  const all = new Map(own);
  const work = [...own];
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(work.length, 4) }, async () => {
      for (let i = next++; i < work.length; i = next++) {
        const [key, ref] = work[i];
        const d = descriptorForRef(ref);
        if (!d) continue;
        const family = await catalogStateAliases(ctx, d).catch(() => undefined);
        if (
          !family ||
          family.aliases.length > 64 ||
          !family.aliases.every((a) => a.k === d.k)
        )
          continue;
        const related = [family.representative, ...family.aliases].map(
          contentRefOf
        );
        if (!related.some((r) => itemKeyFor(r) === key)) continue;
        const keys = new Set<string>();
        for (const r of related) {
          const k = itemKeyFor(r);
          keys.add(k);
          all.set(k, r);
        }
        if (keys.size > 1) aliases.set(key, [...keys]);
      }
    })
  );
  const rows = await watchRowsFor(ctx.watch, [...all.values()]);
  const result = new Map([...rows].filter(([key]) => own.has(key)));
  for (const [key, related] of aliases) {
    const known = related
      .map((k) => rows.get(k))
      .filter((r): r is WatchStateRow => !!r);
    if (!known.length) continue;
    // Same ordering as the history: newest playback row owns its own position,
    // duration, and snapshot. Never add times across different renditions.
    const newest = known.reduce((a, b) =>
      a.sortAt > b.sortAt ||
      (a.sortAt === b.sortAt &&
        ((a.origin === 'local' && b.origin !== 'local') ||
          (a.origin === b.origin && a.itemKey >= b.itemKey)))
        ? a
        : b
    );
    const favorite = known.find((r) => r.favorite);
    result.set(
      key,
      !newest.favorite && favorite
        ? { ...newest, favorite: true, favoriteAt: favorite.favoriteAt }
        : newest
    );
  }
  return result;
}
