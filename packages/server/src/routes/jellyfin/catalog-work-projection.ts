import {
  catalogWorkScope,
  catalogWorkFor,
  type CatalogWork,
  projectCatalogWorks,
  type CatalogPageProjection,
  type CatalogProjectionRow,
  type MetaPreview,
} from '@aiostreams/core';
import type { JellyfinRequestContext } from './context.js';
export function workScope(ctx: JellyfinRequestContext) {
  return catalogWorkScope(ctx.scope(), ctx.profile.id);
}
// Projection runs before pagination and search interleaving limits. The same
// objects reach the DTO builder; never feed their substituted IDs back as
// evidence of what a provider asserted.
const marked = new WeakMap<JellyfinRequestContext, WeakSet<MetaPreview>>();

export function catalogProjectionFor(
  ctx: JellyfinRequestContext
): CatalogPageProjection {
  let observed = marked.get(ctx);
  if (!observed) marked.set(ctx, (observed = new WeakSet()));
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
      cache.add(item);
      return { item, ...(work && { key: 'work|' + work.key }) };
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
