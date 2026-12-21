import { it, expect, vi } from 'vitest';
import type { WatchStateRow } from '@aiostreams/core';
import type { JellyfinRequestContext } from './context.js';
import { nextToAir } from './items.js';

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
  const run = (type: string, season: number) => {
    const meta = {
      id: 'test',
      type,
      videos: videos.map((v) => ({ ...v, season })),
      groups: [{ season, videos }],
    };
    return nextToAir(
      { meta } as unknown as JellyfinRequestContext,
      { t: type, i: meta.id },
      { videoId: 'old', played: false, positionMs: 12000 } as WatchStateRow
    );
  };
  expect(await run('anime', 0)).toMatchObject({
    Id: 'next',
    ParentIndexNumber: 0,
  });
  expect(await run('anime', 1)).toMatchObject({
    Id: 'next',
    ParentIndexNumber: 1,
  });
  expect(await run('series', 1)).toBeNull();
});
