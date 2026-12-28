import '../index.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  AnimeSeason,
  AnimeType,
  type AnimeRecord,
} from '../anime-database/types.js';
import type { MetaPreview } from '../db/schemas.js';
import {
  catalogEpisodeCoordinate,
  identifyCatalogWork,
} from './catalog-work-identity.js';

// The numbers below are controlled fixture identities, not a public mapping
// for either named show. No external catalog, media or account is accessed.
const show: AnimeRecord = {
  rid: 10,
  title: 'PSYREN',
  type: AnimeType.TV,
  ids: {
    malId: 888,
    anilistId: 666,
    kitsuId: 333,
    themoviedbId: 5000,
    imdbId: 'tt0005000',
  },
  imdb: { fromSeason: 1, fromEpisode: 1 },
  tmdb: { seasonNumber: 1, fromEpisode: 1 },
  animeSeason: { season: AnimeSeason.FALL, year: 2026 },
};

function row(id: string, name: string, releaseInfo?: number): MetaPreview {
  return { type: 'series', id, name, releaseInfo };
}

test('an identified release needs no guessed year, and source order or DB rebuild cannot split it', () => {
  const variants = [
    row('mal:888', 'PSYREN', 2026),
    row('anilist:666', 'PSYREN'),
    row('kitsu:333', 'PSYREN', 2026),
  ];
  const check = (items: MetaPreview[], record: AnimeRecord) => {
    const ids = items.map((item) => {
      const work = identifyCatalogWork(item, [record]);
      assert.ok(work, item.id);
      // The media adapter must still get its original ID after projection.
      assert.equal(work.member.id, item.id);
      return work.key;
    });
    assert.equal(new Set(ids).size, 1);
    return ids[0];
  };
  const first = check(variants, show);
  for (const ordering of [
    [variants[2], variants[0], variants[1]],
    [variants[1], variants[2], variants[0]],
    [...variants].reverse(),
  ]) {
    // rid is an internal record-array offset, not an external work identity.
    assert.equal(check(ordering, { ...show, rid: 3001 }), first);
  }
});

test('the same name, year and parent ID cannot assign an unverified alias to either work', () => {
  const unrelated: AnimeRecord = {
    ...show,
    rid: 20,
    ids: { malId: 999, anilistId: 777, themoviedbId: 5000 },
    imdb: undefined,
    tmdb: undefined,
  };
  const a = row('mal:888', 'PSYREN', 2026);
  const b = row('mal:999', 'PSYREN', 2026);
  const unresolved = row('unmapped:other-catalog', 'PSYREN', 2026);
  for (const records of [
    [show, unrelated],
    [unrelated, show],
  ]) {
    const first = identifyCatalogWork(a, records);
    const second = identifyCatalogWork(b, records);
    // Unrecognized records may be kept separate as raw IDs; false matches
    // are forbidden even if multiple releases share exact display metadata.
    if (first && second) assert.notEqual(first.key, second.key);
    const missing = identifyCatalogWork(unresolved, records);
    if (missing && first) assert.notEqual(missing.key, first.key);
    if (missing && second) assert.notEqual(missing.key, second.key);
  }
});

test('known season-local coordinates preserve episode offsets; a special is not a regular episode', () => {
  const member = {
    type: 'series',
    id: 'mal:888',
    numbering: 'entry' as const,
    season: 2,
    firstEpisode: 13,
  };
  assert.deepEqual(catalogEpisodeCoordinate(member, 1, 4), {
    season: 2,
    episode: 16,
  });
  assert.notDeepEqual(
    catalogEpisodeCoordinate(member, 0, 4),
    catalogEpisodeCoordinate(member, 1, 4)
  );
  const direct = {
    type: 'series',
    id: 'tt0005000',
    numbering: 'show' as const,
  };
  assert.deepEqual(catalogEpisodeCoordinate(direct, 2, 16), {
    season: 2,
    episode: 16,
  });
});
