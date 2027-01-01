import assert from 'node:assert/strict';
import { it } from 'node:test';
import type {
  Catalog,
  MetaPreview,
  UserData,
  WatchStateRow,
} from '@aiostreams/core';
import {
  catalogWindow,
  pageTitles,
  roundRobinTitles,
  uniqueTitles,
  warmCatalogs,
  watchTitles,
} from '../../src/routes/jellyfin/cache-warm-plan.js';

const expect = (actual: unknown) => ({
  toEqual: (expected: unknown) => assert.deepEqual(actual, expected),
  toBe: (expected: unknown) => assert.equal(actual, expected),
});

const catalog = (
  id: string,
  extra?: Catalog['extra'],
  type = 'movie'
): Catalog => ({ id, type, name: id, extra });
const title = (id: string, released?: string): MetaPreview => ({
  id,
  type: 'movie',
  name: id,
  released,
});

it('expands merged shelves once without including search-only or live catalogs', () => {
  const a = catalog('one.top');
  const b = catalog('two.latest');
  const search = catalog('one.search', [{ name: 'search', isRequired: true }]);
  const live = catalog('one.live', undefined, 'tv');
  const merged = catalog('aiostreams.merged.home');
  const config = {
    mergedCatalogs: [
      {
        id: merged.id,
        enabled: true,
        catalogIds: ['type=movie&id=two.latest', 'type=movie&id=one.search'],
      },
    ],
  } as Pick<UserData, 'mergedCatalogs'>;
  const all = [a, b, search, live];
  expect(
    warmCatalogs([merged, a, b, search, live], config, (type, id) =>
      all.find((c) => c.type === type && c.id === id)
    )
  ).toEqual([b, a]);
});

it('rotates fairly even when the first shelves are prioritized or the budget is one', () => {
  const all = Array.from({ length: 7 }, (_, i) => catalog('a.' + i));
  const a = catalogWindow(all, 0, 4);
  const b = catalogWindow(all, 2, 4);
  const c = catalogWindow(all, 4, 4);
  expect(a.priority).toEqual(all.slice(0, 2));
  expect(new Set([...a.rotating, ...b.rotating, ...c.rotating]).size).toBe(5);
  expect(catalogWindow(all, 4, 1).rotating).toEqual([all[4]]);
  expect(catalogWindow([], 123, 4).rotating).toEqual([]);
});

it('prioritizes known recent release dates without changing catalog order or guessing future releases', () => {
  const items = [
    title('first'),
    title('future', '2030-01-01'),
    title('recent', '2026-12-09'),
    title('old', '2020-01-01'),
    title('recent', '2026-12-09'),
  ];
  expect(
    pageTitles(items, 2, Date.parse('2026-12-11')).map((t) => t.id)
  ).toEqual(['recent', 'first']);
  expect(items[0].id).toBe('first');
  expect(
    uniqueTitles([
      { type: 'tv', id: 'x' },
      { type: 'movie', id: 'aiostreamserror.x' },
    ])
  ).toEqual([]);
  expect(
    roundRobinTitles([
      [title('a'), title('b')],
      [title('c'), title('a'), title('d')],
    ]).map((t) => t.id)
  ).toEqual(['a', 'c', 'b', 'd']);
  const rows = [
    { mediaType: 'series', baseId: 'series-a' },
    { mediaType: 'movie', baseId: 'movie-b', dropped: true },
  ] as WatchStateRow[];
  expect(watchTitles(rows)).toEqual([{ type: 'series', id: 'series-a' }]);
});

import { SearchIndex } from '../../src/routes/jellyfin/search-index.js';
it('keeps only bounded, unexpired public title fields for the matching alias and revision', async () => {
  const index = new SearchIndex();
  const row = {
    id: 'tt01',
    type: 'movie',
    name: 'Órbita',
    originalTitle: 'Orbit',
    releaseInfo: '2026',
    streams: ['private'],
    _tmdbId: 276365,
    ids: { tvdb: '454920', other: 'private', mal: 'invalid' },
  };
  index.add('mine', 'scope', [row], 1024, 100);
  const find = (query: string, scope = 'scope') =>
    index.find(scope, query, ['mine'], 1024, 10);
  assert.equal((await find('orbita'))[0].id, 'tt01');
  assert.equal((await find('orbit 2026')).length, 1);
  assert.equal((await find('orbita'))[0].streams, undefined);
  assert.deepEqual((await find('orbita'))[0].ids, {
    tmdb: '276365',
    tvdb: '454920',
  });
  assert.equal((await find('orbit', 'other')).length, 0);
  index.add('mine', 'scope', [{ ...row, id: 'tt02' }], 1024, 100);
  assert.equal((await find('orbita')).length, 1);
  assert.equal((await find('orbita'))[0].id, 'tt02');
  assert.ok(index.stats().indexBytes <= 1024);
  assert.equal(
    (await index.find('scope', 'orbita', ['mine'], 1024, 101)).length,
    0
  );
  assert.equal(index.stats().indexBytes, 0);
});

it('repeating a broad warm query does not rotate the capped window', async () => {
  const index = new SearchIndex();
  const rows = Array.from({ length: 160 }, (_, i) => ({
    id: 'tt' + (1000000 + i),
    name: 'Test series ' + i,
    type: 'series',
  }));
  const budget = 1024 * 1024;
  index.add('one', 'scope', rows, budget, 100);
  const find = async () =>
    (await index.find('scope', 'test', ['one'], budget, 10)).map((r) => r.id);
  const first = await find();
  assert.equal(first.length, 96);
  assert.deepEqual(await find(), first);
  assert.deepEqual(await find(), first);
});

it('warm search promotes a late exact alias beyond the loose-match sample', async () => {
  const index = new SearchIndex();
  const size = 2 * 1024 * 1024;
  for (let at = 0; at < 1500; at += 500) {
    index.add(
      'mine',
      'scope',
      Array.from({ length: 500 }, (_, i) => ({
        id: 'tt' + (1000000 + at + i),
        name: 'A Visitante ' + (at + i),
        type: 'series',
      })),
      size,
      100
    );
  }
  const film = {
    id: 'tt3567288',
    type: 'movie',
    name: 'The Visit',
    aliases: ['A Visita'],
    releaseInfo: '2015',
  };
  index.add('mine', 'scope', [film], size, 100);
  index.add('mine', 'other', [{ ...film, id: 'tt9998877' }], size, 100);
  assert.equal(index.stats().indexedTitles, 1502);
  const hits = await index.find('scope', 'A visita', ['mine'], size, 10);
  assert.equal(hits[0].id, film.id);
  assert.equal(hits.length, 96);
  assert.ok(hits.every((hit) => hit.id !== 'tt9998877'));
  let calls = 0;
  assert.deepEqual(
    await index.find(
      'scope',
      'A visita',
      ['mine'],
      size,
      10,
      () => ++calls < 2
    ),
    []
  );
});

it('warm search cannot evict a refreshed row after yielding', async (test) => {
  const index = new SearchIndex();
  const size = 1024 * 1024;
  const row = { id: 'tt1000001', type: 'movie', name: 'A Visita' };
  index.add(
    'mine',
    'scope',
    Array.from({ length: 63 }, (_, i) => ({
      id: 'tt' + (2000000 + i),
      name: 'Other ' + i,
      type: 'movie',
    })),
    size,
    100
  );
  index.add('mine', 'scope', [row], size, 5);
  const priorBytes = index.stats().indexBytes;
  // At entry 64, yield with an expiry candidate already in hand. The scheduled
  // refresh replaces it before the search resumes.
  let calls = 0;
  const clock = test.mock.method(performance, 'now', () =>
    ++calls < 3 ? 0 : 4
  );
  const refresh = setImmediate(() =>
    index.add('mine', 'scope', [row], size, 100)
  );
  try {
    await index.find('scope', 'A visita', ['mine'], size, 10);
    assert.equal(index.stats().indexedTitles, 64);
    assert.equal(index.stats().indexBytes, priorBytes);
  } finally {
    clearImmediate(refresh);
    clock.mock.restore();
  }
  assert.deepEqual(
    (await index.find('scope', 'A visita', ['mine'], size, 10)).map(
      (item) => item.id
    ),
    [row.id]
  );
});
