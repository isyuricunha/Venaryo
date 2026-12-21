import { it, expect, vi } from 'vitest';
import type { WatchStateRow } from '@aiostreams/core';
import type { JellyfinRequestContext } from './context.js';
import { nextToAir, nextUpForSeries } from './items.js';

vi.mock('../../middlewares/ratelimit.js', () => ({}));
vi.mock('./preferences.js', () => ({}));
vi.mock('../../utils/static-errors.js', () => ({}));
vi.mock('./context.js', () => ({}));
vi.mock('./resolve.js', () => ({
  getMeta: async (ctx: { meta: unknown }) => ctx.meta,
}));
vi.mock('@aiostreams/core', () => ({
  Cache: { getInstance: () => ({}) },
  groupSeasons: (meta: { groups: unknown }) => meta.groups,
  watchRowsAndAirTimesFor: async () => ({
    rows: new Map(),
    airTimes: new Map(),
  }),
  itemKeyFor: (ref: { videoId: string }) => ref.videoId,
  airTimeOf: (v: { released: string }) => Date.parse(v.released),
  withTrackerAirTime: (v: object, at: number) => ({
    ...v,
    released: new Date(at).toISOString(),
  }),
  watchRowEpisode: () => null,
  userDataFromRow: () => ({}),
  isUnairedVideo: (v: { released: string }) =>
    Date.parse(v.released) > Date.now(),
  buildContentItem: () => ({}),
  buildEpisode: (
    _ctx: unknown,
    _meta: unknown,
    _item: unknown,
    g: { season: number },
    v: { id: string }
  ) => ({ Id: v.id, ParentIndexNumber: g.season }),
}));
it('Upcoming keeps a followed anime premiere despite an unfinished episode and preserves the provider ID', async () => {
  const videos = [
    { id: 'old', season: 0, episode: 1, released: '2024-01-01' },
    { id: 'later', season: 0, episode: 2, released: '2099-03-01' },
    { id: 'next', season: 0, episode: 3, released: '2099-02-01' },
  ];
  const run = async (type: string, season: number) => {
    const meta = {
      id: 'tmdb:123',
      genres: ['Animação'],
      type,
      videos: videos.map((v) => ({ ...v, season })),
      groups: [{ season, videos: videos.map((v) => ({ ...v, season })) }],
    };
    const ctx = { meta } as unknown as JellyfinRequestContext;
    const d = { t: type, i: meta.id };
    if (season === 1) {
      const last = {
        videoId: 'old',
        played: false,
        positionMs: 12000,
      } as WatchStateRow;
      expect(await nextUpForSeries(ctx, d, last)).toMatchObject({ Id: 'old' });
    }
    return nextToAir(ctx, d, Date.parse('2026-12-21'));
  };
  expect(await run('anime', 0)).toMatchObject({
    Id: 'next',
    ParentIndexNumber: 0,
  });
  expect(await run('anime', 1)).toMatchObject({
    Id: 'next',
    ParentIndexNumber: 1,
  });
  expect(await run('series', 1)).toMatchObject({
    Id: 'next',
    ParentIndexNumber: 1,
  });
  expect(await run('series', 0)).toBeNull();
});

it('uses the current profile when selecting unplayed dates, including tracker dates', async () => {
  const core = await import('@aiostreams/core');
  const now = Date.parse('2026-12-21');
  const videos = [
    { id: 'one', season: 1, episode: 1, released: '2026-12-20' },
    { id: 'two', season: 1, episode: 2 },
    { id: 'three', season: 1, episode: 3, released: '2026-12-28' },
  ];
  const d = { t: 'series', i: 'tmdb:123' };
  const meta = { type: d.t, id: d.i, videos, groups: [{ season: 1, videos }] };
  const state = vi
    .spyOn(core, 'watchRowsAndAirTimesFor')
    .mockImplementation(async (scope) => ({
      rows: new Map<string, WatchStateRow>(
        scope.profile === 'first'
          ? [['two', { played: true } as WatchStateRow]]
          : []
      ),
      airTimes: new Map([['two', Date.parse('2026-12-23')]]),
    }));
  try {
    const run = (profile: string, at = now) =>
      nextToAir(
        { meta, watch: { profile } } as unknown as JellyfinRequestContext,
        d,
        at
      );
    expect(await run('first')).toMatchObject({ Id: 'three' });
    expect(await run('second')).toMatchObject({ Id: 'two' });
    expect(await run('second', Date.parse('2026-12-28'))).toBeNull();
  } finally {
    state.mockRestore();
  }
});
