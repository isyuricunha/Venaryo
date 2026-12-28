import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deflateRawSync } from 'node:zlib';
import '../index.js';
import { AnimeRepository } from '../db/repositories/anime.js';
import { AIOStreams } from '../main/index.js';
import { Cache } from '../utils/cache.js';
import {
  episodeAlias,
  mergeAnimeSeasons,
  pairEpisodes,
  parentSeason,
  seasonIdentity,
} from './anime-alias.js';
import type { AnimeRecord } from '../anime-database/types.js';
import type { ParsedMeta, UserData } from '../db/schemas.js';

const record = {
  type: 'TV',
  ids: { malId: 42, anilistId: 44, imdbId: 'tt1234567', themoviedbId: 55 },
  imdb: { fromSeason: 3, fromEpisode: 1 },
  tmdb: { seasonNumber: 3 },
} as AnimeRecord;
function nika(e = 0, m = 42) {
  return (
    (e ? 'nikaanimev2:' : 'nikaanime2:') +
    deflateRawSync(
      JSON.stringify({ v: 1, m, a: 44, s: e ? 3 : 0, e })
    ).toString('base64url')
  );
}
const main = {
  type: 'series',
  id: 'tt1234567',
  name: 'Series',
  videos: [1, 2].map((episode) => ({
    episode,
    season: 3,
    id: 'tt1234567:3:' + episode,
  })),
} as ParsedMeta;
const child = {
  type: 'series',
  id: nika(),
  name: 'Series III',
  videos: [2, 1].map((episode) => ({ episode, season: 3, id: nika(episode) })),
} as ParsedMeta;

test('only unambiguous, non-special season mappings qualify', () => {
  const show = seasonIdentity(child.id)!;
  assert.equal(parentSeason(show, [record], main.id), 3);
  assert.equal(parentSeason(show, [record], 'tmdb:55'), 3);
  assert.equal(parentSeason(show, [record, record], main.id), undefined);
  assert.equal(parentSeason(show, [record], 'tt7654321'), undefined);
  assert.equal(
    parentSeason(show, [{ ...record, imdb: { fromSeason: 0 } }], main.id),
    undefined
  );
  assert.equal(
    parentSeason(
      show,
      [{ ...record, imdb: { fromSeason: 3, fromEpisode: 7 } }],
      main.id
    ),
    undefined
  );
  assert.equal(
    parentSeason(show, [{ ...record, tmdb: { seasonNumber: 2 } }], main.id),
    undefined
  );
  assert.equal(seasonIdentity('nikaanime2:invalid'), undefined);
});

test('episode matching rejects partial seasons, wrong coordinates and unrelated identities', () => {
  const videos = child.videos!;
  assert.equal(pairEpisodes(main, child, 3)?.get('tt1234567:3:1'), nika(1));
  for (const replacement of [
    videos.slice(1),
    [videos[0], videos[0]],
    [videos[0], { ...videos[1], id: nika(1, 99) }],
    [videos[0], { ...videos[1], id: nika(2) }],
  ])
    assert.equal(
      pairEpisodes(main, { ...child, videos: replacement }, 3),
      undefined
    );
});

test('only collapse after preserving the exact addon route, isolated by user', async (t) => {
  const user = { uuid: 'fixture' } as UserData;
  const values = new Map<string, unknown>();
  t.mock.method(Cache, 'getInstance', () => ({
    set: async (k: string, v: unknown) => values.set(k, v),
    get: async (k: string) => values.get(k),
  }));
  t.mock.method(
    AnimeRepository,
    'findSearchCandidates',
    async () => new Map([['malId:42', [record]]])
  );
  const engine = Object.assign(Object.create(AIOStreams.prototype), {
    ctx: {
      manifests: {},
      addons: [{ instanceId: 'regular' }, { instanceId: 'alternate' }],
      supportedResources: {
        regular: [{ name: 'stream', types: ['series'] }],
        alternate: [
          { name: 'stream', types: ['series'], idPrefixes: ['nikaanimev2:'] },
        ],
      },
    },
    getUserData: () => user,
    getMeta: async (_: string, id: string) => ({
      data: id === main.id ? { ...main, id: 'tmdb:55' } : child,
    }),
  });
  assert.deepEqual(await mergeAnimeSeasons(engine, [child, main]), [main]);
  assert.deepEqual(await episodeAlias(user, 'tt1234567:3:1'), {
    video: nika(1),
    providers: ['alternate'],
  });
  assert.equal(
    await episodeAlias({ ...user, uuid: 'other' }, 'tt1234567:3:1'),
    undefined
  );
  engine.ctx.addons.pop();
  assert.deepEqual(await mergeAnimeSeasons(engine, [child, main]), [
    child,
    main,
  ]);
});
