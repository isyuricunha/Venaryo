import {
  descriptorForWatchRow,
  getWatchStateProvider,
  itemKeyFor,
  latestSpellings,
  type WatchKind,
  type WatchStateRow,
} from '@aiostreams/core';
import type { Response } from 'express';
import type { JellyfinRequestContext } from './context.js';
import { contentRefOf } from './items.js';
import { personalWatchRows } from './personal-catalog-groups.js';

/** A page counts distinct, still-resumable episodes or films, not raw editions.
 * Read in bounded batches. A completed sibling must not revive older progress. */
export async function personalResumeRows(
  ctx: JellyfinRequestContext,
  wanted: number,
  kinds: WatchKind[],
  signal?: AbortSignal
): Promise<WatchStateRow[]> {
  const provider = getWatchStateProvider();
  const out: WatchStateRow[] = [];
  const seen = new Set<string>();
  let after: Pick<WatchStateRow, 'sortAt' | 'itemKey'> | undefined;
  const batchSize = Math.min(64, Math.max(8, wanted));
  while (out.length < wanted) {
    signal?.throwIfAborted();
    const batch = await provider.listResume(ctx.watch, batchSize, kinds, after);
    if (!batch.length) break;
    signal?.throwIfAborted();
    const rows = await latestSpellings(ctx.watch, batch);
    const refs = rows.map((r) => contentRefOf(descriptorForWatchRow(r)));
    signal?.throwIfAborted();
    const winners = await personalWatchRows(ctx, refs, signal);
    signal?.throwIfAborted();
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

/** A client that disconnects or times out should not start new batches. Do not
 * report a deliberately truncated scan as an empty or complete Jellyfin page. */
export async function readResumePage(
  ctx: JellyfinRequestContext,
  wanted: number,
  kinds: WatchKind[],
  res: Response,
  closed: AbortSignal,
  deadline = AbortSignal.timeout(15_000)
): Promise<WatchStateRow[] | null> {
  const signal = AbortSignal.any([closed, deadline]);
  let interrupted!: () => void;
  const cancellation = new Promise<never>((_, reject) => {
    interrupted = () => reject(signal.reason);
    signal.addEventListener('abort', interrupted, { once: true });
  });
  try {
    signal.throwIfAborted();
    return await Promise.race([
      personalResumeRows(ctx, wanted, kinds, signal),
      cancellation,
    ]);
  } catch (error) {
    if (!signal.aborted || signal.reason !== error) throw error;
    if (!closed.aborted && !res.headersSent)
      res
        .set('Retry-After', '5')
        .set('Cache-Control', 'no-store')
        .status(503)
        .json({
          Message:
            'Resume information is temporarily unavailable. Try again shortly.',
        });
    return null;
  } finally {
    signal.removeEventListener('abort', interrupted);
  }
}
