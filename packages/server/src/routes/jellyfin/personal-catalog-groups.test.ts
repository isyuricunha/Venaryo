import { expect, it, vi } from 'vitest';
import type {
  ContentDescriptor,
  ContentRef,
  WatchStateRow,
} from '@aiostreams/core';
import type { JellyfinRequestContext } from './context.js';

const mock = vi.hoisted(() => ({ aliases: vi.fn(), lookup: vi.fn() }));
vi.mock('./resolve.js', () => ({ catalogStateAliases: mock.aliases }));
vi.mock('./items.js', () => ({
  contentRefOf: (
    d: Extract<ContentDescriptor, { k: 'episode' }>
  ): ContentRef => ({
    kind: 'episode',
    type: d.t,
    baseId: d.i,
    season: d.s,
    episode: d.e,
    videoId: d.v,
  }),
}));
vi.mock('@aiostreams/core', async () => ({
  newestWatchRow: (
    await import(
      new URL('../../../../core/dist/watch-state/types.js', import.meta.url)
        .pathname
    )
  ).newestWatchRow,
  itemKeyFor: (r: ContentRef) => 'e|' + r.videoId,
  watchRowsFor: mock.lookup,
  encodeItemId: vi.fn(),
  decodeItemId: vi.fn(),
}));
import { personalWatchRows } from './personal-catalog-groups.js';

it('takes the newest position and preserves the favorite, but never guesses an episode across seasons or profiles', async () => {
  const ep = (i: string, s: number, e: number) => ({
    k: 'episode' as const,
    t: 'anime',
    i,
    s,
    e,
    v: i + ':' + s + ':' + e,
  });
  const original = ep('series', 2, 12),
    legacy = ep('dub', 1, 12),
    other = ep('series', 1, 12);
  const ref = (d: typeof original): ContentRef => ({
    kind: 'episode',
    type: d.t,
    baseId: d.i,
    season: d.s,
    episode: d.e,
    videoId: d.v,
  });
  const row = (
    d: typeof original,
    positionMs: number,
    sortAt: number,
    favorite: boolean
  ) =>
    ({
      itemKey: 'e|' + d.v,
      positionMs,
      sortAt,
      durationMs: 1000 + positionMs,
      origin: 'local',
      favorite,
      favoriteAt: favorite ? 1 : null,
    }) as WatchStateRow;
  const main = row(original, 42, 20, false),
    dub = row(legacy, 182, 10, true),
    previousSeason = row(other, 301, 30, false);
  const dataset = new Map(
    [main, dub, previousSeason].map((r) => [r.itemKey, r])
  );
  const a = {
    watch: { uuid: 'same', profile: 'a' },
    scope: () => 'revision',
  } as JellyfinRequestContext;
  const b = {
    ...a,
    watch: { uuid: 'same', profile: 'b' },
  } as JellyfinRequestContext;
  mock.aliases.mockImplementation(async (ctx, d) =>
    ctx.watch.profile === 'a' && [original.v, legacy.v].includes(d.v)
      ? { representative: original, aliases: [original, legacy] }
      : undefined
  );
  mock.lookup.mockImplementation(
    async (scope, refs: ContentRef[]) =>
      new Map(
        scope.profile === 'a'
          ? refs.flatMap((r) => {
              const key = 'e|' + r.videoId;
              return dataset.has(key) ? [[key, dataset.get(key)]] : [];
            })
          : []
      )
  );
  const read = await personalWatchRows(a, [ref(legacy), ref(other)]);
  expect([...read.keys()]).toEqual(
    expect.arrayContaining([dub.itemKey, previousSeason.itemKey])
  );
  expect(read.has(main.itemKey)).toBe(false);
  expect(read.get(dub.itemKey)).toMatchObject({
    positionMs: 42,
    durationMs: 1042,
    favorite: true,
  });
  expect(read.get(previousSeason.itemKey)).toBe(previousSeason);
  expect(main.favorite).toBe(false);
  expect(await personalWatchRows(b, [ref(original)])).toEqual(new Map());
  expect(mock.lookup).toHaveBeenCalledTimes(2);
});
