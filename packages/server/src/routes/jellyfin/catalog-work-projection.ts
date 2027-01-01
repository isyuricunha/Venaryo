import {
  catalogWorkScope,
  catalogWorkFor,
  type CatalogWork,
  projectCatalogWorks,
  type CatalogPageProjection,
  type CatalogProjectionRow,
  type MetaPreview,
  type JellyfinItem,
} from '@aiostreams/core';
import type { JellyfinRequestContext } from './context.js';
export function workScope(ctx: JellyfinRequestContext) {
  return catalogWorkScope(ctx.scope(), ctx.profile.id);
}
// Projection runs before pagination and search interleaving limits. The same
// objects reach the DTO builder; never feed their substituted IDs back as
// evidence of what a provider asserted.
const marked = new WeakMap<
  JellyfinRequestContext,
  WeakMap<MetaPreview, string | undefined>
>();
const listedWorks = new WeakMap<JellyfinItem, string>();

/** Keep proof with this exact DTO. Never infer it from a title or a later page. */
export function markProjectedItem(
  ctx: JellyfinRequestContext,
  preview: MetaPreview,
  item: JellyfinItem
): JellyfinItem {
  const key = marked.get(ctx)?.get(preview);
  if (key && (item.Type === 'Movie' || item.Type === 'Series'))
    listedWorks.set(item, item.Type + '|' + key);
  return item;
}

/** Unproved entries still deduplicate by their original public DTO ID. */
export function firstCatalogListing() {
  const ids = new Map<string, string | undefined>();
  const works = new Set<string>();
  return (item: JellyfinItem) => {
    const work = listedWorks.get(item);
    const knownId = ids.has(item.Id);
    const fresh = !knownId && (!work || !works.has(work));
    // A repeated ID may gain proof, but conflicting evidence on an already
    // proved ID must not swallow an unrelated title on a subsequent shelf.
    if (!knownId || !ids.get(item.Id)) {
      ids.set(item.Id, work);
      if (work) works.add(work);
    }
    return fresh;
  };
}

export function catalogProjectionFor(
  ctx: JellyfinRequestContext
): CatalogPageProjection {
  let observed = marked.get(ctx);
  if (!observed) marked.set(ctx, (observed = new WeakMap()));
  const cache = observed;
  return async (previews) => {
    if (!previews.length) return [];
    // A later progressive frame can supply evidence absent from an earlier
    // frame. Always reconsider the entire raw frame in its original order.
    const projections = await projectCatalogWorks(
      workScope(ctx),
      previews,
      await ctx.engine()
    );
    let works = stateWorks.get(ctx);
    if (!works) stateWorks.set(ctx, (works = new Map()));
    for (const { item, work } of projections) {
      if (work)
        for (const m of work.members)
          works.set(JSON.stringify([m.type, m.id]), Promise.resolve(work));
      else works.delete(JSON.stringify([item.type, item.id]));
    }
    return projections.map(({ item, work }): CatalogProjectionRow => {
      const key = work && 'work|' + work.key;
      // Concurrent shelves can reuse the same raw object. Do not overwrite
      // the proof already attached to a different snapshot of that object.
      const snapshot =
        cache.has(item) && cache.get(item) !== key ? { ...item } : item;
      cache.set(snapshot, key);
      return { item: snapshot, ...(key && { key }) };
    });
  };
}

export async function visiblePreviews(
  ctx: JellyfinRequestContext,
  rows: MetaPreview[]
) {
  const seen = marked.get(ctx);
  if (rows.every((row) => seen?.has(row))) return rows;
  return (await catalogProjectionFor(ctx)(rows)).map((row) => row.item);
}

// Episode grids can contain thousands of rows for one show. Share only
// within this request and invalidate after discovery publishes new aliases.
const stateWorks = new WeakMap<
  JellyfinRequestContext,
  Map<string, Promise<CatalogWork | null>>
>();
export function stateWork(
  ctx: JellyfinRequestContext,
  type: string,
  id: string
) {
  let cache = stateWorks.get(ctx);
  if (!cache) stateWorks.set(ctx, (cache = new Map()));
  const key = JSON.stringify([type, id]);
  let pending = cache.get(key);
  if (!pending) {
    pending = catalogWorkFor(workScope(ctx), type, id).catch(() => null);
    cache.set(key, pending);
  }
  return pending;
}
export function resetStateWorks(ctx: JellyfinRequestContext) {
  stateWorks.delete(ctx);
}
