import assert from 'node:assert/strict';
import test, { before, after } from 'node:test';
import '../index.js';
import { initialiseConfig } from '../config/index.js';
import { initDb, closeDb } from '../db/db.js';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { MetaPreview } from '../db/schemas.js';
import type { AIOStreams } from '../main/index.js';
import {
  collectionMembers,
  getCatalogPage,
  type CatalogPageProjection,
} from './library.js';
import type { Catalog } from './dto.js';
let temp: string;
before(async () => {
  temp = await mkdtemp(join(tmpdir(), 'catalog-page-'));
  await initDb('sqlite://' + join(temp, 'fixture.sqlite'));
  await initialiseConfig();
});
after(async () => {
  await closeDb();
  await rm(temp, { recursive: true, force: true });
});

const catalog = (id: string): Catalog =>
  ({ id, type: 'series', name: id, extra: [{ name: 'skip' }] }) as Catalog;
const item = (id: string): MetaPreview => ({ id, type: 'series', name: id });
const project: CatalogPageProjection = async (rows) =>
  rows.map((row) => ({
    item: row.id.startsWith('psy-') ? item('canonical-psy') : row,
    key: row.id.startsWith('psy-') ? 'work:psy' : 'work:' + row.id,
  }));
function engine(pages: Record<string, string[][]>) {
  return {
    getUserData: () => ({ uuid: 'isolated-page-test' }),
    findAddonCatalog: (_t: string, id: string) => catalog(id),
    getCatalog: async (_t: string, id: string, extras?: string) => {
      const skip = Number(new URLSearchParams(extras).get('skip')) || 0;
      const arr = pages[id] ?? [];
      const size = arr[0]?.length || 1;
      return { data: (arr[Math.floor(skip / size)] ?? []).map(item) };
    },
  } as unknown as AIOStreams;
}
test('canonical pagination counts one title before StartIndex, fills a page across a duplicate, and honors cold starts', async () => {
  const service = engine({
    A: [
      ['psy-dub', 'one'],
      ['psy-sub', 'two'],
      ['three', 'four'],
    ],
  });
  const a = await getCatalogPage(service, catalog('A'), {
    startIndex: 0,
    limit: 2,
    project,
  });
  const b = await getCatalogPage(service, catalog('A'), {
    cursorKey: 'same-profile',
    startIndex: 2,
    limit: 2,
    project,
    exactTotal: true,
  });
  assert.deepEqual(
    a.items.map((x) => x.id),
    ['canonical-psy', 'one']
  );
  assert.deepEqual(
    b.items.map((x) => x.id),
    ['two', 'three']
  );
  assert.equal(b.total, 5);
  const warm = await getCatalogPage(service, catalog('A'), {
    cursorKey: 'same-profile',
    startIndex: 2,
    limit: 2,
    project,
    exactTotal: true,
  });
  assert.deepEqual(warm, b);
});
test('explicit collection members and successive catalogs share a canonical exclusion set', async () => {
  const service = engine({
    A: [['psy-dub', 'one']],
    B: [
      ['one', 'psy-sub'],
      ['two', 'three'],
    ],
  });
  const collection = {
    items: [item('psy-listed')],
    sources: [
      { type: 'series', catalogId: 'A' },
      { type: 'series', catalogId: 'B' },
    ],
  };
  for (const merge of [undefined, 'interleaved', 'alternating'] as const) {
    const out = await collectionMembers(
      service,
      { collection: { ...collection, ...(merge && { merge }) } },
      { startIndex: 0, limit: 8, project, exactTotal: true }
    );
    const ids = out.items.map((i) => i.id);
    assert.equal(out.total, 4);
    assert.deepEqual(
      new Set(ids),
      new Set(['canonical-psy', 'one', 'two', 'three'])
    );
  }
});

test('bounded supplemental reads do not exceed the raw page budget or walk after cancellation', async () => {
  const calls: number[] = [];
  const controller = new AbortController();
  let cancel = false;
  const service = {
    getUserData: () => ({ uuid: 'refill-budget-fixture' }),
    getCatalog: async (_type: string, _id: string, extras?: string) => {
      const skip = Number(new URLSearchParams(extras).get('skip')) || 0;
      calls.push(skip);
      if (cancel) controller.abort();
      return { data: [item('item-' + skip)] };
    },
  } as unknown as AIOStreams;
  const bounded = await getCatalogPage(service, catalog('budget'), {
    startIndex: 1,
    limit: 12,
    maxPages: 4,
    project,
  });
  assert.deepEqual(calls, [0, 1, 2, 3]);
  assert.deepEqual(
    bounded.items.map((x) => x.id),
    ['item-1', 'item-2', 'item-3']
  );
  assert.equal(bounded.hasMore, true);
  calls.length = 0;
  cancel = true;
  const interrupted = await getCatalogPage(service, catalog('budget'), {
    startIndex: 0,
    limit: 12,
    maxPages: 4,
    project,
    signal: controller.signal,
  });
  assert.deepEqual(calls, [0]);
  assert.equal(interrupted.items.length, 0);
});
