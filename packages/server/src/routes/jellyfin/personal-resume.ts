import {
  descriptorForWatchRow,
  getWatchStateProvider,
  itemKeyFor,
  latestSpellings,
  type WatchKind,
  type WatchStateRow,
} from '@aiostreams/core';
import type { JellyfinRequestContext } from './context.js';
import { contentRefOf } from './items.js';
import { personalWatchRows } from './personal-catalog-groups.js';

/** A page counts distinct, still-resumable episodes or films, not raw editions.
 * Read in bounded batches. A completed sibling must not revive older progress. */
export async function personalResumeRows(
  ctx: JellyfinRequestContext,
  wanted: number,
  kinds: WatchKind[]
): Promise<WatchStateRow[]> {
  const provider = getWatchStateProvider();
  const out: WatchStateRow[] = [];
  const seen = new Set<string>();
  let after: Pick<WatchStateRow, 'sortAt' | 'itemKey'> | undefined;
  const batchSize = Math.min(64, Math.max(8, wanted));
  while (out.length < wanted) {
    const batch = await provider.listResume(ctx.watch, batchSize, kinds, after);
    if (!batch.length) break;
    const rows = await latestSpellings(ctx.watch, batch);
    const refs = rows.map((r) => contentRefOf(descriptorForWatchRow(r)));
    const winners = await personalWatchRows(ctx, refs);
    for (const [i, row] of rows.entries()) {
      const key = itemKeyFor(refs[i]);
      // A malformed/import-only descriptor is never evidence for a different
      // item. Keep its stored identity unless a verified sibling supersedes it.
      const winner = key === row.itemKey ? winners.get(key) : undefined;
      if (winner && (winner.itemKey !== row.itemKey || winner.positionMs <= 0))
        continue;
      if (seen.has(row.itemKey)) continue;
      seen.add(row.itemKey);
      out.push(winner ?? row);
      if (out.length === wanted) return out;
    }
    if (batch.length < batchSize) break;
    after = batch[batch.length - 1];
  }
  return out;
}
