import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deflateRawSync } from 'node:zlib';
import '../index.js';
import type { AnimeRecord } from '../anime-database/types.js';
import {
  catalogEpisodeCoordinate,
  identifyCatalogWork,
  catalogNikaProofs,
  possibleNikaAlias,
} from './catalog-work-identity.js';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initialiseConfig } from '../config/index.js';
import { closeDb, initDb } from '../db/db.js';
import { AnimeRepository } from '../db/repositories/anime.js';
import {
  projectCatalogWorks,
  catalogWorkFor,
  catalogWorkScope,
} from './catalog-works.js';

const r = (
  rid: number,
  year: number,
  mal: number,
  anilist: number,
  season: number
): AnimeRecord =>
  ({
    rid,
    title: season === 2 ? 'Shelter Season 2' : 'Shelter',
    type: 'TV',
    synonyms: season === 2 ? ['After the Rain II'] : ['Rainfall'],
    animeSeason: { season: 'FALL', year },
    ids: {
      imdbId: 'tt1000001',
      themoviedbId: 700001,
      malId: mal,
      anilistId: anilist,
    },
    imdb: { id: 'tt1000001', fromSeason: season, fromEpisode: 1 },
    tmdb: { seasonNumber: season, fromEpisode: 1 },
  }) as AnimeRecord;
const s1 = r(1, 2024, 101, 201, 1),
  s2 = r(2, 2026, 102, 202, 2);
const envelope = (
  m: number,
  a: number,
  y: number,
  s: number,
  e: number,
  id = '123',
  provider = 'homura'
) =>
  'nikaanime2:' +
  deflateRawSync(
    JSON.stringify({
      v: 1,
      m,
      a,
      y,
      s,
      e,
      r: {
        [provider]: {
          candidates: [{ id, type: 'anime', numbering: 'relative' }],
        },
      },
    })
  ).toString('base64url');
const item = (id: string, name: string, year?: number, type = 'series') => ({
  type,
  id,
  name,
  releaseInfo: year,
});
test('same public show, distinct entry numbering, original member ID and stable work identity across rebuild', () => {
  const a = identifyCatalogWork(
    item(envelope(102, 202, 2026, 0, 0), 'After the Rain II', 2026),
    [s2]
  )!;
  const b = identifyCatalogWork(item('tmdb:700001', 'Shelter', 2024), [
    s1,
    s2,
  ])!;
  assert.equal(a.key, b.key);
  assert.equal(a.member.numbering, 'entry');
  assert.deepEqual(catalogEpisodeCoordinate(a.member, 1, 12), {
    season: 2,
    episode: 12,
  });
  assert.deepEqual(catalogEpisodeCoordinate(a.member, 2, 12), {
    season: 2,
    episode: 12,
  });
  assert.equal(catalogEpisodeCoordinate(a.member, 0, 12), undefined);
  assert.equal(catalogEpisodeCoordinate(a.member, 3, 12), undefined);
  assert.deepEqual(catalogEpisodeCoordinate(b.member, 1, 12), {
    season: 1,
    episode: 12,
  });
  assert.equal(
    identifyCatalogWork(item('mal:102', 'Shelter', 2026), [
      { ...s2, rid: 9001 },
    ])?.key,
    a.key
  );
});
test('contradictory year, provider identifiers, item types, ambiguous titles, and unverified names fail open', () => {
  assert.equal(
    identifyCatalogWork(item(envelope(102, 0, 2024, 0, 0), 'Shelter', 2024), [
      s2,
    ]),
    undefined
  );
  assert.equal(
    identifyCatalogWork(item(envelope(102, 201, 2026, 0, 0), 'A', 2026), [
      s1,
      s2,
    ]),
    undefined
  );
  assert.equal(
    identifyCatalogWork(item('movie:101', 'Shelter', 2024, 'movie'), [s1]),
    undefined
  );
  assert.equal(
    identifyCatalogWork(item('afhd:1001', 'Rainfall (Dublado)', 2024), [
      s1,
      { ...s1, rid: 440, ids: { malId: 4001 } },
    ]),
    undefined
  );
  assert.equal(
    identifyCatalogWork(item('random:1001', 'Rainfall', 2024), [s1]),
    undefined
  );
  assert.equal(
    identifyCatalogWork(item('afhd:1001', 'Rainfall'), [s1]),
    undefined
  );
  assert.equal(
    identifyCatalogWork(item('afhd:1001', 'Rainfall (Dublado)', 2024), [s1])
      ?.key,
    'series:tt1000001'
  );
});
test('yearless Nika requires exact scoped provider candidate; equal numbers across providers cannot bridge', () => {
  const strong = item(
    envelope(102, 202, 2026, 0, 0),
    'After the Rain II',
    2026
  );
  const unknown = item(envelope(0, 0, 0, 1, 12), 'After the Rain II');
  const alternate = item(
    envelope(0, 0, 0, 1, 12, '123', 'tomato'),
    'After the Rain II'
  );
  const other = item(envelope(0, 0, 0, 1, 12), 'Shelter');
  const a = identifyCatalogWork(strong, [s2])!;
  assert.equal(identifyCatalogWork(unknown, [s2]), undefined);
  assert.ok(
    catalogNikaProofs(strong, [s2], a).includes(
      possibleNikaAlias(unknown, [s2])[0]
    )
  );
  assert.ok(
    !catalogNikaProofs(strong, [s2], a).includes(
      possibleNikaAlias(alternate, [s2])[0]
    )
  );
  assert.ok(
    !catalogNikaProofs(strong, [s2], a).includes(
      possibleNikaAlias(other, [s1, s2])[0]
    )
  );
  assert.notEqual(
    catalogWorkScope('revA', 'P1'),
    catalogWorkScope('revA', 'P2')
  );
  assert.notEqual(
    catalogWorkScope('revA', 'P1'),
    catalogWorkScope('revB', 'P1')
  );
});

test('SQLite retains all opaque routes across pages and isolates profiles', async (t) => {
  const temp = await mkdtemp(join(tmpdir(), 'venaryo-works-'));
  t.after(async () => {
    await closeDb();
    await rm(temp, { recursive: true, force: true });
  });
  await initDb('sqlite://' + join(temp, 'test.sqlite'));
  await initialiseConfig();
  await AnimeRepository.publish({
    records: [s1, s2],
    fingerprint: 'fixture',
    sources: ['fixture'],
    allSources: ['fixture'],
  });
  const scope = catalogWorkScope('revision', '');
  assert.ok(scope);
  const engine = { canGetMeta: () => true };
  const strong = item(
    envelope(102, 202, 2026, 1, 12),
    'After the Rain II',
    2026
  );
  const weak = item(envelope(0, 0, 0, 1, 12), 'After the Rain II');
  const afhd = item('afhd:555', 'After the Rain II', 2026);
  const first = await projectCatalogWorks(scope, [strong, afhd], engine);
  assert.equal(first.length, 1);
  const second = await projectCatalogWorks(scope, [weak], engine);
  assert.equal(second[0].work?.members.length, 3);
  const combined = await projectCatalogWorks(
    scope,
    [weak, strong, afhd],
    engine
  );
  assert.equal(combined.length, 1);
  assert.deepEqual(combined[0].work, second[0].work);
  for (const row of [weak, strong, afhd]) {
    assert.deepEqual(
      await catalogWorkFor(scope, row.type, row.id),
      second[0].work
    );
    assert.equal(
      await catalogWorkFor(
        catalogWorkScope('revision', 'other'),
        row.type,
        row.id
      ),
      null
    );
  }
  const mixed = item(
    envelope(101, 202, 2024, 0, 0, 'legacy'),
    'Shelter Season 2',
    2024
  );
  const verified = item(
    envelope(101, 201, 2024, 0, 0, 'legacy'),
    'Shelter',
    2024
  );
  assert.equal(
    (await projectCatalogWorks(scope, [mixed], engine))[0].work,
    undefined
  );
  const joined = await projectCatalogWorks(scope, [mixed, verified], engine);
  assert.equal(joined.length, 1);
  assert.equal(
    joined[0].work?.members.find((m) => m.id === mixed.id)?.season,
    1
  );
});
