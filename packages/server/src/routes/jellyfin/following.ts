import {
  decodeItemId,
  getDb,
  seriesIdOf,
  seriesKeyOf,
  sql,
  type WatchStateRow,
} from '@aiostreams/core';
import {
  groupedPersonalIds,
  personalGroups,
} from './personal-catalog-groups.js';
import type { JellyfinRequestContext } from './context.js';

export type ScheduledSeries = Pick<
  WatchStateRow,
  'mediaType' | 'baseId' | 'videoId' | 'seriesKey' | 'matchKey'
>;

const keyOf = (row: ScheduledSeries) =>
  `${row.mediaType}|${seriesIdOf(row.baseId, row.videoId, row.mediaType)}`;

/** Use explicit follows first, but keep richer watch-state identities for the
 * same show (notably tracker match keys). Never merge distinct provider IDs by
 * display name, which could collapse remakes or different anime seasons. */
export function combineScheduledSeries(
  explicit: ScheduledSeries[],
  recent: WatchStateRow[],
  listed: WatchStateRow[],
  watchlistLimit: number
): ScheduledSeries[] {
  const watching = new Set(recent.map(keyOf));
  const fromWatchState = [
    ...recent,
    ...listed
      .filter(
        (row) =>
          row.kind === 'series' && !row.dropped && !watching.has(keyOf(row))
      )
      .slice(0, watchlistLimit),
  ];
  const byKey = new Map(explicit.map((row) => [keyOf(row), row]));
  for (const row of fromWatchState) {
    const key = keyOf(row);
    byKey.set(key, row);
  }
  return [...byKey.values()];
}

/** An explicit follow belongs to the viewer scope, not to the inherited
 * configuration. A series can be followed before it has a watch-state row. */
export async function listFollowedSeries(
  ctx: JellyfinRequestContext,
  limit: number
): Promise<ScheduledSeries[]> {
  const rows = await getDb().query<{ item: string }>(sql`
    SELECT item FROM viewer_interests
    WHERE uuid=${ctx.uuid} AND profile=${ctx.profile.id} AND followed IS NOT NULL
    ORDER BY followed DESC,item LIMIT ${limit}
  `);
  const items: ScheduledSeries[] = [];
  const ids = rows.map((r) => r.item);
  const mapped = await personalGroups(ctx, ids);
  for (const [original] of groupedPersonalIds(ids, mapped)) {
    // The follow endpoint only accepts series descriptors. Invalid or obsolete
    // IDs must not stop the rest of this profile's calendar.
    const primary = mapped.get(original)?.primary ?? original;
    const decoded =
      (await decodeItemId(primary)) ??
      (primary !== original ? await decodeItemId(original) : null);
    if (decoded?.kind !== 'descriptor' || decoded.descriptor.k !== 'series')
      continue;
    const d = decoded.descriptor;
    items.push({
      mediaType: d.t,
      baseId: d.i,
      seriesKey: seriesKeyOf(d.i),
    });
  }
  return items;
}
