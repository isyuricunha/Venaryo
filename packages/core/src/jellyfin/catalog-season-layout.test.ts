import assert from 'node:assert/strict';
import { test } from 'node:test';
import '../index.js';
import type { AnimeRecord } from '../anime-database/types.js';
import { deriveCatalogSeasonLayout } from './catalog-season-layout.js';

function record(
  rid: number,
  season: number,
  fromEpisode = 1,
  sourceSeason = 1
): AnimeRecord {
  return {
    rid,
    type: 'TV',
    ids: { imdbId: 'tt21030032', themoviedbId: 203737, thetvdbId: 421069 },
    imdb: { id: 'tt21030032', fromSeason: season, fromEpisode: 1 },
    tmdb: { seasonNumber: sourceSeason, fromEpisode },
    tvdb: { seasonNumber: season },
  } as AnimeRecord;
}

test('derives consecutive season boundaries from public provider coordinates, including an unplaced later range', () => {
  const unknown = { ...record(4, 4, 36), imdb: undefined };
  const records = [record(1, 1), record(2, 2, 12), record(3, 3, 25), unknown];
  const expected = {
    ids: ['tt21030032', 'tmdb:203737', 'tvdb:421069'],
    splits: [
      {
        sourceSeason: 1,
        firstEpisode: 12,
        season: 2,
        lastEpisode: 24,
        laterSeasons: [],
      },
      {
        sourceSeason: 1,
        firstEpisode: 25,
        season: 3,
        lastEpisode: 35,
        laterSeasons: [],
      },
    ],
  };
  for (const id of expected.ids)
    assert.deepEqual(deriveCatalogSeasonLayout(id, records), expected);
  assert.equal(deriveCatalogSeasonLayout('tt1234', records), undefined);
});

test('keeps ambiguous providers and split cours unchanged, and requires unplaced later seasons in the feed', () => {
  const s2 = record(2, 2, 26);
  const later = {
    ...record(3, 3),
    ids: { imdbId: 'tt21030032' },
    tmdb: undefined,
    tvdb: undefined,
  };
  assert.deepEqual(
    deriveCatalogSeasonLayout('tt21030032', [record(1, 1), s2, later])?.splits,
    [{ sourceSeason: 1, firstEpisode: 26, season: 2, laterSeasons: [3] }]
  );
  const negative = [
    [{ ...s2, tvdb: { seasonNumber: 1 } }],
    [{ ...s2, imdb: { ...s2.imdb, fromEpisode: 2 } }],
    [s2, { ...s2, rid: 5, ids: { ...s2.ids, imdbId: 'tt1234' } }],
    [s2, { ...record(6, 3, 26) }],
    [record(6, 2, 26, 2)],
  ];
  for (const rows of negative)
    assert.equal(
      deriveCatalogSeasonLayout('tt21030032', [record(1, 1), ...rows]),
      undefined
    );
});
