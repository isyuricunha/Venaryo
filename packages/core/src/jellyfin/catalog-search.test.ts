import assert from 'node:assert/strict';
import { test } from 'node:test';
import { relevantCatalogHits } from './catalog-search.js';
import type { MetaPreview } from '../db/schemas.js';

const shelf: MetaPreview[] = Array.from({ length: 30 }, (_, i) => ({
  id: 'tt' + (10000 + i),
  type: 'series',
  name: 'Unrelated title ' + i,
}));

test('drops an unfiltered browse shelf while keeping title, alias and year matches', () => {
  const page = [
    ...shelf,
    {
      id: 'a',
      type: 'series',
      name: 'Os Vingadores: A Série',
      releaseInfo: '1999',
    },
    {
      id: 'b',
      type: 'series',
      name: 'Another title',
      originalTitle: 'Vingadores',
    },
    {
      id: 'c',
      type: 'series',
      name: 'Another title',
      aliases: ['Os Vingadores'],
    },
  ];
  const hits = (q: string) =>
    relevantCatalogHits(page, q, true).map((x) => x.id);
  assert.deepEqual(hits('Os Vingadores'), ['a', 'b', 'c']);
  assert.deepEqual(hits('vingadores serie 1999'), ['a']);
  assert.deepEqual(hits('Naruto'), []);
  assert.deepEqual(hits('tt10001'), ['tt10001']);
  assert.equal(page.length, 33);
});

test('leaves dedicated multilingual searches, short responses and strong results alone', () => {
  assert.equal(relevantCatalogHits(shelf, 'Avengers', false), shelf);
  const short = shelf.slice(0, 3);
  assert.equal(relevantCatalogHits(short, 'Naruto', true), short);
  assert.equal(relevantCatalogHits(shelf, 'unrelated', true), shelf);
});
