import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  catalogSearchScorer,
  rankCatalogSearch,
  relevantCatalogHits,
} from './catalog-search.js';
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

const visit: MetaPreview = {
  id: 'tt3567288',
  type: 'movie',
  name: 'The Visit',
  aliases: ['A Visita'],
  releaseInfo: '2015',
};
const visitor: MetaPreview = {
  id: 'other',
  type: 'series',
  name: 'A Visitante',
};
const obscure: MetaPreview = {
  id: 'unmatched',
  type: 'series',
  name: 'Localized by the catalog but not published as an alias',
};

test('exact aliases beat partial words and unknown labels without inventing translations', () => {
  const rows = [visitor, obscure, visit];
  const score = catalogSearchScorer('Á vÍsItA')!;
  assert.deepEqual(rankCatalogSearch(rows, score), [visit, visitor, obscure]);
  assert.deepEqual(rows, [visitor, obscure, visit]);
  assert.equal(score({ ...visit, aliases: [] }), score(obscure));
  assert.equal(relevantCatalogHits(rows, 'A visita', false), rows);
});

test('a real release year separates namesakes without guessing from the title', () => {
  const exact = { ...visit, name: 'A Visita' };
  const older = { ...exact, id: 'tt1000015', releaseInfo: 1995 };
  const anotherKind = { ...exact, id: 'tt1000016', type: 'series' };
  const years = catalogSearchScorer('a visita (2015)')!;
  assert.deepEqual(rankCatalogSearch([older, anotherKind, exact], years), [
    anotherKind,
    exact,
    older,
  ]);
  assert.deepEqual(
    rankCatalogSearch(
      [older, anotherKind, exact],
      catalogSearchScorer('a visita')!
    ),
    [older, anotherKind, exact]
  );
  assert.ok(
    catalogSearchScorer('blade runner 2049')!({
      id: 'tt1856101',
      type: 'movie',
      name: 'Blade Runner 2049',
      releaseInfo: '2017',
    }) > 0
  );
});

test('separate aliases never combine into artificial title evidence', () => {
  const score = catalogSearchScorer('a visita lunar')!;
  assert.equal(score({ ...visit, aliases: ['A Visita', 'Lua Lunar'] }), 0);
  assert.ok(score({ ...visit, originalTitle: 'A Visita Lunar' }) > 0);
  assert.equal(catalogSearchScorer('a'), undefined);
  assert.equal(catalogSearchScorer('x '.repeat(65)), undefined);
});

test('high evidence survives a capped window, with stable ties and no duplicate removal', () => {
  const variants = Array.from({ length: 120 }, (_, i) => ({
    ...visitor,
    id: 'other-' + i,
  }));
  const score = catalogSearchScorer('A visita')!;
  assert.deepEqual(rankCatalogSearch([...variants, visit], score, 3), [
    visit,
    variants[0],
    variants[1],
  ]);
  assert.ok(catalogSearchScorer('tt3567288')!(visit) > score(visit));
});

test('retains multi-token prefix hits on a bulk browse shelf without joining aliases', () => {
  const match: MetaPreview = {
    id: 'fixture:silver-harp-vale',
    type: 'series',
    name: 'Silver Harp Vale',
  };
  const split: MetaPreview = {
    id: 'fixture:split',
    type: 'series',
    name: 'Silver Forest',
    aliases: ['Golden Harp'],
    description: 'A silver harp...',
  };
  const page = [...shelf.slice(0, 10), split, match];
  assert.equal(page.length, 12);
  for (const term of ['Sil Ha', 'Silver H', 'Sil Harp']) {
    assert.deepEqual(relevantCatalogHits(page, term, true), [match]);
  }
  const score = catalogSearchScorer('Sil Ha')!;
  const strong = { ...match, id: 'fixture:exact', name: 'Sil Ha' };
  const lastPrefix = { ...match, id: 'fixture:word', name: 'Sil Harbor' };
  assert.deepEqual(
    rankCatalogSearch([match, split, lastPrefix, strong], score),
    [strong, lastPrefix, match, split]
  );
  assert.equal(score(split), 0);
});
