import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import '../index.js';
import type { AnimeRecord } from '../anime-database/types.js';
import { AnimeRepository } from '../db/repositories/anime.js';
import { initialiseConfig } from '../config/index.js';
import { closeDb, initDb } from '../db/db.js';
import { zeusReleaseFields } from './catalog-zeus.js';
import {
  catalogEpisodeCoordinate,
  catalogWorkDiscoveryEligible,
  identifyCatalogWork,
  needsCatalogNameLookup,
} from './catalog-work-identity.js';
import {
  catalogWorkFor,
  catalogWorkScope,
  projectCatalogWorks,
} from './catalog-works.js';

const title = 'One Case, Two Seasons. Season 2';
const record = {
  rid: 811,
  title,
  type: 'TV',
  synonyms: ['The Case: Second Season'],
  animeSeason: { season: 'FALL', year: 2026 },
  ids: { imdbId: 'tt1000111', themoviedbId: 111, malId: 222 },
  imdb: { id: 'tt1000111', fromSeason: 2, fromEpisode: 1, title: 'One Case' },
  tmdb: { seasonNumber: 2 },
} as AnimeRecord;
const packed = (p: unknown, ns = 'zeusanime2:') =>
  ns + deflateRawSync(JSON.stringify(p)).toString('base64url');
const packet = (p: Record<string, unknown> = {}) => ({
  v: 1,
  t: title,
  s: 2,
  e: 13,
  d: 0,
  ...p,
});
const card = (p: Record<string, unknown> = {}) => ({
  id: packed(packet(p)),
  type: 'series',
  name: typeof p.t === 'string' ? p.t : title,
  releaseInfo: 2026,
});

test('decode bounded v1 release identity only; ignore route, poster, language variant and upload time as identity', () => {
  assert.deepEqual(
    zeusReleaseFields(
      packed(packet({ c: '1980-01-02', p: 'poster', r: { opaque: 'unused' } }))
    ),
    { title, season: 2, episode: 13 }
  );
  for (const id of [
    packed(packet(), 'zeusanimev2:'),
    packed(packet(), 'other:'),
    'zeusanime2:%',
    'zeusanime2:' + 'X'.repeat(8192),
    packed(null),
    packed([]),
    packed(packet({ t: 'A'.repeat(40000) })),
    ...[
      { v: 2 },
      { e: 0 },
      { s: -1 },
      { d: 2 },
      { d: '0' },
      { s: 1.5 },
      { e: 32768 },
      { t: 'ab' },
      { t: 'bad\nname' },
    ].map((p) => packed(packet(p))),
  ])
    assert.equal(zeusReleaseFields(id), undefined);
});

test('different episodes and languages from one exact, independently mapped edition keep original IDs', () => {
  const a = card({ e: 13, d: 0 }),
    b = card({ e: 10, d: 1 }),
    relative = card({ s: 1, e: 2, d: 1 });
  for (const item of [a, b, relative]) {
    assert.equal(catalogWorkDiscoveryEligible(item), true);
    assert.equal(needsCatalogNameLookup(item), true);
    const found = identifyCatalogWork(item, [record])!;
    assert.equal(found.key, 'series:tt1000111');
    assert.equal(found.member.id, item.id);
    assert.deepEqual(catalogEpisodeCoordinate(found.member, 1, 2), {
      season: 2,
      episode: 2,
    });
    assert.deepEqual(catalogEpisodeCoordinate(found.member, 2, 13), {
      season: 2,
      episode: 13,
    });
  }
  assert.equal(
    identifyCatalogWork({ ...a, releaseInfo: undefined }, [record])?.key,
    'series:tt1000111'
  );
  assert.equal(
    identifyCatalogWork(card({ t: 'The Case: Second Season' }), [record])?.key,
    'series:tt1000111'
  );
});

test('never promote an ambiguous edition, a conflicting ID/year or a parent label alone', () => {
  const raw = card();
  for (const other of [
    { ...record, rid: 912, ids: { imdbId: 'tt9000123', malId: 123 } },
    { ...record, rid: 913, type: 'SPECIAL' },
    { ...record, rid: 914, animeSeason: { season: 'FALL', year: 1980 } },
  ] as AnimeRecord[]) {
    assert.equal(identifyCatalogWork(raw, [record, other]), undefined);
  }
  for (const r of [
    { ...record, type: 'MOVIE' },
    { ...record, type: 'OVA' },
    { ...record, tmdb: { seasonNumber: 3 } },
    { ...record, imdb: { id: 'tt9000000', fromSeason: 2 } },
    { ...record, imdb: { ...record.imdb, fromEpisode: 5 } },
    { ...record, trakt: { isSplitCour: true } },
    { ...record, ids: { imdbId: record.ids.imdbId } },
    { ...record, ids: { malId: 222 } },
    { ...record, imdb: undefined, tmdb: undefined },
  ] as AnimeRecord[])
    assert.equal(identifyCatalogWork(raw, [r]), undefined);
  for (const item of [
    { ...raw, name: 'A different work' },
    { ...raw, type: 'movie' },
    { ...raw, releaseInfo: 1981 },
    { ...raw, ids: { imdb: 'tt1000112' } },
    { ...raw, ids: { imdb: 'tt1000111' }, imdb_id: 'tt1000112' },
    { ...raw, _tmdbId: 111, moviedb_id: 999 },
    { ...raw, collection: true },
    { ...raw, behaviorHints: { defaultVideoId: 'an-explicit-direct-item' } },
    card({ t: 'One Case' }),
    card({ s: 3 }),
    card({ d: null }),
  ])
    assert.equal(identifyCatalogWork(item, [record]), undefined);
});

test('catalog projection joins releases across pages and isolates a saturated work from its neighbors', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'venaryo-zeus-'));
  t.after(async () => {
    await closeDb();
    await rm(dir, { recursive: true, force: true });
  });
  await initDb('sqlite://' + join(dir, 'fixture.sqlite'));
  await initialiseConfig();
  const other = {
    ...record,
    rid: 812,
    title: 'Stone Lantern',
    synonyms: [],
    ids: { imdbId: 'tt1000222', malId: 224 },
    imdb: { id: 'tt1000222', fromSeason: 1, fromEpisode: 1 },
    tmdb: undefined,
  } as AnimeRecord;
  await AnimeRepository.publish({
    records: [record, other],
    fingerprint: 'zeus-fixture',
    sources: ['fixture'],
    allSources: ['fixture'],
  });
  const engine = { canGetMeta: () => true };
  const scope = catalogWorkScope('zeus-regression', 'viewer-a');
  const ep13 = card({ e: 13, d: 0 }),
    ep10 = card({ e: 10, d: 1 }),
    sub10 = card({ e: 10, d: 0 });
  await projectCatalogWorks(scope, [ep13], engine);
  const joined = await projectCatalogWorks(scope, [ep10, sub10, ep13], engine);
  assert.equal(joined.length, 1);
  assert.equal(joined[0].work?.key, 'series:tt1000111');
  assert.deepEqual(
    new Set(joined[0].work?.members.map((m) => m.id)),
    new Set([ep13.id, ep10.id, sub10.id])
  );
  assert.deepEqual(
    await catalogWorkFor(scope, 'series', ep13.id),
    joined[0].work
  );
  assert.equal(
    await catalogWorkFor(
      catalogWorkScope('zeus-regression', 'viewer-b'),
      'series',
      ep13.id
    ),
    null
  );
  const many = Array.from({ length: 70 }, (_, i) => card({ e: i + 1, d: 0 }));
  const neighbor = [
    card({ t: 'Stone Lantern', s: 1, e: 5, d: 1 }),
    card({ t: 'Stone Lantern', s: 1, e: 5, d: 0 }),
  ];
  const projected = await projectCatalogWorks(
    scope,
    [...many, ...neighbor],
    engine
  );
  assert.equal(projected.length, many.length + 1);
  assert.deepEqual(
    projected.slice(0, -1).map((r) => r.item.id),
    many.map((r) => r.id)
  );
  assert.equal(projected.at(-1)?.work?.members.length, 2);
  assert.equal(await catalogWorkFor(scope, 'series', ep13.id), null);
});
