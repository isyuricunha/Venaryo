import assert from 'node:assert/strict';
import { test, before, after } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import '../index.js';
import { initialiseConfig } from '../config/index.js';
import { initDb, closeDb } from '../db/db.js';
import type { MetaPreview } from '../db/schemas.js';
import type { AIOStreams } from '../main/index.js';
import { searchCatalogs, type CatalogPageProjection } from './library.js';
import type { Catalog } from './dto.js';

let temp: string;
before(async () => {
  temp = await mkdtemp(join(tmpdir(), 'catalog-search-order-'));
  await initDb('sqlite://' + join(temp, 'fixture.sqlite'));
  await initialiseConfig();
});
after(async () => {
  await closeDb();
  await rm(temp, { recursive: true, force: true });
});

const catalog = (id: string, type: string): Catalog => ({
  id,
  type,
  name: id,
  extra: [{ name: 'search', isRequired: true }],
});
const noise = (i: number, type = 'movie'): MetaPreview => ({
  id: 'fixture:noise-' + i,
  type,
  name: i ? 'Mahouka / Shingeki OVA fixture ' + i : 'Visitor',
});

test('local title evidence survives per-catalog truncation and keeps the projected identity', async () => {
  const film: MetaPreview = {
    id: 'tt3567288',
    name: 'The Visit',
    aliases: ['A Visita'],
    releaseInfo: '2015',
    type: 'movie',
  };
  const duplicate: MetaPreview = {
    ...film,
    id: 'fixture:canonical-visit',
    aliases: [],
  };
  const visits = [catalog('anime', 'series'), catalog('films', 'movie')];
  const calls: string[] = [];
  const engine = {
    getCatalogs: () => visits,
    getUserData: () => ({ uuid: 'search-order-fixture' }),
    getCatalog: async (_: string, id: string) => {
      calls.push(id);
      return {
        data:
          id === 'anime'
            ? [noise(0, 'series'), noise(1, 'series')]
            : [
                ...Array.from({ length: 104 }, (_, i) => noise(i + 2)),
                duplicate,
                film,
              ],
      };
    },
  } as unknown as AIOStreams;
  // Keep the original canonical card even if the exact label was asserted by
  // a different verified member. Sorting supplies position, not identity.
  let candidateOrder: string[] = [];
  const project: CatalogPageProjection = async (rows) => {
    candidateOrder = rows.map((row) => row.id);
    return rows
      .filter((row) => row.id !== duplicate.id)
      .map((row) => ({
        item: row.id === film.id ? duplicate : row,
      }));
  };
  const found = await searchCatalogs(
    engine,
    'A visita',
    2,
    undefined,
    undefined,
    {
      project,
    }
  );
  assert.deepEqual(candidateOrder.slice(0, 2), [film.id, 'fixture:noise-0']);
  assert.deepEqual(
    found.map((row) => row.id),
    [duplicate.id, 'fixture:noise-0']
  );
  assert.deepEqual(calls.sort(), ['anime', 'films']);
});

test('a late exact result overtakes the provisional looser matches', async () => {
  const visits = [catalog('fast', 'series'), catalog('late', 'movie')];
  const exact = { id: 'fixture:exact', type: 'movie', name: 'A Visita' };
  const previews: string[][] = [];
  let resolved!: () => void;
  const first = new Promise<void>((resolve) => {
    resolved = resolve;
  });
  const engine = {
    getCatalogs: () => visits,
    getUserData: () => ({ uuid: 'search-late-fixture' }),
    getCatalog: async (_: string, id: string) => {
      if (id === 'late') {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            first,
            new Promise<void>((resolve) => {
              timer = setTimeout(resolve, 500);
            }),
          ]);
        } finally {
          clearTimeout(timer);
        }
        return { data: [exact] };
      }
      return { data: [noise(0, 'series'), noise(1, 'series')] };
    },
  } as unknown as AIOStreams;
  const found = await searchCatalogs(
    engine,
    'A visita',
    4,
    undefined,
    undefined,
    {
      project: async (rows) => rows.map((item) => ({ item })),
      preview: async (rows) => {
        previews.push(rows.map((row) => row.id));
        resolved();
      },
    }
  );
  assert.deepEqual(previews[0], ['fixture:noise-0', 'fixture:noise-1']);
  assert.deepEqual(
    found.map((row) => row.id),
    [exact.id, ...previews[0]]
  );
});

test('a bulk browse shelf retains a multi-prefix match through the live final order', async () => {
  const visits = [
    {
      ...catalog('browse', 'series'),
      extra: [{ name: 'search', isRequired: false }],
    },
    catalog('late', 'movie'),
  ];
  const match: MetaPreview = {
    id: 'fixture:prefix',
    type: 'series',
    name: 'Silver Harp Vale',
  };
  const exact: MetaPreview = {
    id: 'fixture:exact-prefix',
    type: 'movie',
    name: 'Sil Ha',
  };
  const previews: string[][] = [];
  let resolved!: () => void;
  const first = new Promise<void>((resolve) => {
    resolved = resolve;
  });
  const engine = {
    getCatalogs: () => visits,
    getUserData: () => ({ uuid: 'search-prefix-fixture' }),
    getCatalog: async (_: string, id: string) => {
      if (id === 'late') {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            first,
            new Promise<void>((resolve) => {
              timer = setTimeout(resolve, 500);
            }),
          ]);
        } finally {
          clearTimeout(timer);
        }
        return { data: [exact] };
      }
      return {
        data: [
          ...Array.from({ length: 11 }, (_, i) => noise(i, 'series')),
          match,
        ],
      };
    },
  } as unknown as AIOStreams;
  const found = await searchCatalogs(
    engine,
    'Sil Ha',
    2,
    undefined,
    undefined,
    {
      project: async (rows) => rows.map((item) => ({ item })),
      preview: async (rows) => {
        previews.push(rows.map((row) => row.id));
        resolved();
      },
    }
  );
  assert.deepEqual(previews[0], [match.id]);
  assert.deepEqual(
    found.map((row) => row.id),
    [exact.id, match.id]
  );
});
