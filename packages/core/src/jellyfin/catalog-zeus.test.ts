import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import '../index.js';
import type { AnimeRecord } from '../anime-database/types.js';
import { AnimeRepository } from '../db/repositories/anime.js';
import { initialiseConfig } from '../config/index.js';
import { closeDb, initDb } from '../db/db.js';
import { Cache } from '../utils/cache.js';
import { zeusReleaseFields } from './catalog-zeus.js';
import {
  catalogEpisodeCoordinate,
  catalogMemberReleaseCoordinate,
  catalogLookupIds,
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

test('accept a canonical padded envelope, reject trailing streams, malformed UTF-8 and spare base64 bits', () => {
  const packBytes = (b: Buffer) => 'zeusanime2:' + b.toString('base64url');
  const bytes = deflateRawSync(JSON.stringify(packet()));
  assert.equal(
    zeusReleaseFields(packBytes(Buffer.concat([bytes, Buffer.of(5, 6)]))),
    undefined
  );
  assert.equal(
    zeusReleaseFields(packBytes(Buffer.concat([bytes, bytes]))),
    undefined
  );
  const latin = Buffer.from(JSON.stringify(packet({ extra: 'X' })));
  latin[latin.indexOf('"X"') + 1] = 0xff;
  assert.equal(zeusReleaseFields(packBytes(deflateRawSync(latin))), undefined);
  const p = [0, 1, 2, 34, 567, 8888, 12345]
    .map((n) => packed(packet({ c: n })).slice('zeusanime2:'.length))
    .find((s) => s.length % 4 !== 0)!;
  assert.ok(p);
  assert.deepEqual(
    zeusReleaseFields(
      'zeusanime2:' + p.padEnd(Math.ceil(p.length / 4) * 4, '=')
    ),
    { title, season: 2, episode: 13 }
  );
  assert.equal(zeusReleaseFields('zeusanime2:' + p + '==='), undefined);
  const abc =
    'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const stale = p.slice(0, -1) + abc[abc.indexOf(p.at(-1)!) ^ 1];
  assert.deepEqual(
    Buffer.from(stale, 'base64url'),
    Buffer.from(p, 'base64url')
  );
  assert.equal(zeusReleaseFields('zeusanime2:' + stale), undefined);
});

test('different episodes and languages from one exact, independently mapped edition keep original IDs', () => {
  const a = card({ e: 13, d: 0 }),
    b = card({ e: 10, d: 1 }),
    relative = card({ s: 1, e: 2, d: 1 });
  assert.deepEqual(
    catalogMemberReleaseCoordinate(
      identifyCatalogWork(relative, [record])!.member
    ),
    { season: 2, episode: 2 }
  );
  assert.deepEqual(
    catalogMemberReleaseCoordinate(identifyCatalogWork(a, [record])!.member),
    { season: 2, episode: 13 }
  );
  assert.equal(
    catalogMemberReleaseCoordinate({
      numbering: 'show',
      type: 'series',
      id: a.id,
    }),
    undefined
  );
  assert.equal(
    catalogMemberReleaseCoordinate({
      ...identifyCatalogWork(a, [record])!.member,
      firstEpisode: 3,
    }),
    undefined
  );
  // A missing IMDb placement cannot borrow TMDB's season numbering.
  assert.equal(
    identifyCatalogWork(a, [{ ...record, imdb: undefined } as AnimeRecord])
      ?.key,
    'series:tmdb:111'
  );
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
  // SQL lower(label) supplies a superset of byte-exact editions. Neither
  // normalization nor an explicit provider ID may widen a Zeus candidate set.
  assert.equal(
    identifyCatalogWork(raw, [
      { ...record, title: title.replace('One Case', 'One  Case') },
    ]),
    undefined
  );
  assert.equal(
    identifyCatalogWork(raw, [
      { ...record, title: title.replace('One', 'Ｏne') },
    ]),
    undefined
  );
  assert.equal(
    identifyCatalogWork(raw, [{ ...record, title: title.toUpperCase() }]),
    undefined
  );
  assert.equal(
    identifyCatalogWork({ ...raw, name: title + ' (Dublado)' }, [record])?.key,
    'series:tt1000111'
  );
  assert.deepEqual(
    catalogLookupIds({ ...raw, ids: { imdb: 'tt1000111' } }),
    []
  );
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

test('catalog projection joins large groups across pages and keeps neighboring works distinct', async (t) => {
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
  assert.equal(projected.length, 2);
  assert.equal(projected[0].work?.key, 'series:tt1000111');
  assert.equal(projected[0].work?.members.length, many.length + 1);
  assert.equal(projected.at(-1)?.work?.members.length, 2);
  assert.deepEqual(
    await catalogWorkFor(scope, 'series', many.at(-1)!.id),
    projected[0].work
  );
  const later = await projectCatalogWorks(scope, [many.at(-1)!], engine);
  assert.equal(later[0].item.id, projected[0].item.id);
  // Over-budget exact-name batches (513 candidate rows) return no name
  // evidence. A single strong-looking provider ID from the preview must not
  // "rescue" one candidate from that incomplete superset.
  const crowded = Array.from({ length: 513 }, (_, i) => ({
    ...record,
    rid: 20000 + i,
    title: 'Crowded Title',
    synonyms: [],
    ids: { imdbId: 'tt' + (300000 + i), malId: 55000 + i },
    imdb: { id: 'tt' + (300000 + i), fromSeason: 2, fromEpisode: 1 },
    tmdb: undefined,
  })) as AnimeRecord[];
  const medium = ['Medium Alpha', 'Medium Beta'].flatMap((title, group) =>
    Array.from({ length: 300 }, (_, i) => ({
      ...crowded[i],
      title,
      rid: 40000 + group * 300 + i,
    }))
  );
  const fingerprint = 'zeus-crowded-fixture';
  await AnimeRepository.publish({
    records: [...crowded, other, ...medium],
    fingerprint,
    sources: ['fixture'],
    allSources: ['fixture'],
  });
  const only = { ...card({ t: 'Crowded Title' }), ids: { imdb: 'tt300000' } };
  const missing = card({ t: 'No matching edition' });
  const exact = await AnimeRepository.findCatalogTitles([
    only.name,
    other.title!,
    missing.name,
    'Medium Alpha',
    'Medium Beta',
  ]);
  assert.equal(exact.has(only.name), false);
  assert.deepEqual(
    exact.get(other.title!)?.map((r) => r.rid),
    [other.rid]
  );
  assert.deepEqual(exact.get(missing.name), []);
  assert.equal(exact.get('Medium Alpha')?.length, 300);
  assert.equal(exact.has('Medium Beta'), false);
  // The old namespace may contain a false negative from a saturated batch.
  // Never reuse it under the new explicit-completeness contract.
  const key = createHash('sha256')
    .update(JSON.stringify([fingerprint, other.title]))
    .digest('hex');
  await Cache.getInstance<string, AnimeRecord[]>(
    'venaryo:anime-catalog-exact-name-v1',
    2048,
    'memory'
  ).set(key, [], 3600);
  const attempts: string[][] = [];
  const query = AnimeRepository.findCatalogTitles.bind(AnimeRepository);
  t.mock.method(
    AnimeRepository,
    'findCatalogTitles',
    async (names: readonly string[]) => {
      attempts.push([...names]);
      return query(names);
    }
  );
  const firstPage = [
    only,
    ...neighbor,
    missing,
    {
      ...card(),
      id: 'afhd:90000',
      name: other.title!,
      originalTitle: only.name,
    },
  ];
  const exhausted = await projectCatalogWorks(
    catalogWorkScope('saturated-label', 'viewer-a'),
    firstPage,
    engine
  );
  assert.equal(exhausted.length, 4);
  assert.equal(exhausted[0].item.id, only.id);
  assert.equal(exhausted[0].work, undefined);
  assert.equal(exhausted[1].work?.members.length, 2);
  assert.equal(exhausted[2].item.id, missing.id);
  assert.equal(exhausted[2].work, undefined);
  assert.equal(exhausted[3].item.id, 'afhd:90000');
  assert.equal(exhausted[3].work, undefined);
  assert.deepEqual(
    new Set(attempts[0]),
    new Set([only.name, other.title, missing.name])
  );
  const next = await projectCatalogWorks(
    catalogWorkScope('saturated-label-next', 'viewer-a'),
    [only, ...neighbor, missing],
    engine
  );
  assert.equal(next.length, 3);
  assert.equal(next[1].work?.key, 'series:tt1000222');
  assert.equal(next[1].work?.members.length, 2);
  assert.deepEqual(attempts[1], [only.name]); // cache true positive/negative only
  assert.equal(next[0].work, undefined);
  assert.equal(next[2].work, undefined);
  // A label deferred by the aggregate budget must be queryable later.
  const alpha = card({ t: 'Medium Alpha' }),
    beta = card({ t: 'Medium Beta' });
  const deferred = await projectCatalogWorks(scope, [alpha, beta], engine);
  assert.equal(deferred.length, 2);
  assert.deepEqual(attempts[2], ['Medium Alpha', 'Medium Beta']);
  const retried = await projectCatalogWorks(scope, [alpha, beta], engine);
  assert.equal(retried.length, 2);
  assert.deepEqual(attempts[3], ['Medium Beta']);
  assert.equal((await query(['Medium Beta'])).get('Medium Beta')?.length, 300);
});
