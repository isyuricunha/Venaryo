/* eslint-disable lingui/no-unlocalized-strings -- catalog fixtures */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { BaseItemDto } from './types';
import { requestedCatalogItems, canonicalChildId } from './catalog-lookup';
import { titleCards, titleGrouping } from './title-cards';

function row(
  Id: string,
  Name: string,
  extra: Partial<BaseItemDto> = {}
): BaseItemDto {
  return { Id, Type: 'Movie', Name, ProductionYear: 2012, ...extra };
}

test('keeps each descriptor accessible and prefers a resumable card without mutating cache pages', () => {
  const rows = [
    row('one', 'OS VINGADORES: THE AVENGERS'),
    row('two', 'The Avengers', { ProviderIds: { Imdb: 'tt0848228' } }),
    row('three', 'Os Vingadores: The Avengers [L]', {
      UserData: { Key: 'three', PlaybackPositionTicks: 42 },
    }),
    row('four', 'The Avengers', { ProductionYear: 1998 }),
    row('five', 'The Avengers', { Type: 'Series' }),
  ];
  const before = structuredClone(rows);
  const cards = titleCards([...rows, rows[0]]);
  assert.deepEqual(
    cards.map((c) => c.item.Id),
    ['three', 'four', 'five']
  );
  assert.deepEqual(cards[0].alternatives.map((r) => r.Id).sort(), [
    'one',
    'two',
  ]);
  assert.deepEqual(before, rows);
  assert.equal(titleCards(rows, false).length, 5);
});

test('keeps conflicting IDs, unknown years, split cours, specials and episodes separate', () => {
  const rows = [
    row('1', 'Saga', { ProviderIds: { Imdb: 'tt011', AniList: '5' } }),
    row('2', 'Saga', { ProviderIds: { Imdb: 'tt011', AniList: '6' } }),
    row('3', 'Saga', { ProviderIds: { Imdb: 'tt010' } }),
    row('4', 'Saga'),
    row('5', 'Saga', { ProductionYear: null }),
    row('6', 'Saga II'),
    row('7', 'Saga: Part 2'),
    row('8', 'Saga (OVA)'),
    row('9', 'Saga', { Type: 'Episode' }),
    row('10', 'Saga', { Type: 'Episode' }),
    row('11', 'Saga', { Type: 'BoxSet' }),
  ];
  assert.equal(titleCards(rows).length, rows.length);
});

test('groups provider labels with accents and punctuation and respects separate seasons', () => {
  const series = (id: string, name: string, year: number) =>
    row(id, name, { Type: 'Series', ProductionYear: year });
  const input = [
    series('1', 'Os Vingadores A Serie', 1999),
    series('2', 'OS VINGADORES: A SÉRIE', 1999),
    series('3', 'Naruto Shippuden', 2007),
    series('4', 'NARUTO SHIPPUDEN [L]', 2007),
    series('5', 'Naruto Shippuden 2', 2007),
    series('6', 'Naruto', 2002),
  ];
  assert.deepEqual(
    titleCards(input).map((c) => c.alternatives.length),
    [1, 1, 0, 0]
  );
});

test('uses exact movie IDs for translations but never a shared series parent alone', () => {
  const attrs = { ProviderIds: { Imdb: 'tt4154756' } };
  const first = row('m1', 'Vingadores: Guerra Infinita', attrs);
  const second = row('m2', 'Avengers: Infinity War', attrs);
  const show = {
    ...attrs,
    Type: 'Series' as const,
    OriginalTitle: 'Shared show title',
  };
  const cards = titleCards([
    first,
    second,
    row('s1', 'Part one', show),
    row('s2', 'Part two', show),
  ]);
  assert.deepEqual(
    cards.map((c) => c.item.Id),
    ['m1', 's1', 's2']
  );
  assert.equal(cards[0].alternatives[0].Id, 'm2');
});

test('does not fold unrelated Japanese titles or distinct editions', () => {
  assert.equal(
    titleCards([
      row('1', 'はな'),
      row('2', 'ばな'),
      row('3', 'はな (Extended)'),
    ]).length,
    3
  );
});

test('localized TVDB and TMDB previews share one card in either order and both remain accessible', () => {
  const a = row('tvdb:454920', 'Pause: A War Between Humans and AI', {
    Type: 'Series',
    ProductionYear: 2024,
    ProviderIds: { Tmdb: '276365', Tvdb: '454920' },
  });
  const b = row('tmdb:276365', '暂停！智序重组', {
    Type: 'Series',
    ProductionYear: 2024,
    ProviderIds: { TMDB: '276365' },
  });
  for (const rows of [
    [a, b],
    [b, a],
  ]) {
    assert.deepEqual(titleCards(rows), [{ item: a, alternatives: [b] }]);
    assert.equal(titleCards(rows, false).length, 2);
  }
  const resumed = { ...b, UserData: { Key: 'b', PlaybackPositionTicks: 20 } };
  assert.deepEqual(titleCards([a, resumed]), [
    { item: resumed, alternatives: [a] },
  ]);
});

test('shared show IDs do not absorb split releases, conflicting providers or other media', () => {
  const a = row('a', 'Series', {
    Type: 'Series',
    ProviderIds: { Tmdb: '42', AniList: '99' },
  });
  const b = { ...a, Id: 'b', Name: 'Série' };
  for (const other of [
    { ...b, Type: 'Movie' as const },
    { ...b, ProductionYear: 2013 },
    { ...b, ProviderIds: { Tmdb: '42', AniList: '123' } },
    { ...b, IndexNumber: 2 },
    ...[
      'Season 2',
      '2ª Temporada',
      'Part One',
      'Cour 2',
      'Saga II',
      'OVA',
      '第2季',
      'Special',
    ].map((Name) => ({ ...b, Name })),
  ])
    assert.equal(titleCards([a, other]).length, 2, other.Name);
  assert.equal(titleCards([a, b]).length, 1);
});

test('canonical cards keep one real navigation target across pages; never guess from labels', () => {
  const group = { Type: 'Series' as const, ProductionYear: 2026 };
  const a = row('canonical', 'PSYREN', group);
  const b = row('canonical', 'PSYREN (Dublado)', group);
  const noYear = row('canonical', 'PSYREN [L]', {
    ...group,
    ProductionYear: null,
  });
  const unrelated = row('conflicting', 'PSYREN', group);
  const remake = row('remake', 'PSYREN', { ...group, ProductionYear: 1990 });
  const raw = [a, b, unrelated, noYear, remake];
  const before = structuredClone(raw);
  assert.deepEqual(titleCards(raw, titleGrouping(true, true)), [
    { item: a, alternatives: [] },
    { item: unrelated, alternatives: [] },
    { item: remake, alternatives: [] },
  ]);
  assert.deepEqual(raw, before);
  assert.equal(titleGrouping(true, false), 'canonical');
  assert.equal(titleGrouping(false, true), true);
  assert.equal(titleGrouping(false, false), false);
});

test('canonical cards retain both seasons, unknown records and episodes with different IDs', () => {
  const s1 = row('s1', 'Ao no Hako', { Type: 'Series' });
  const s2 = row('s2', 'Ao no Hako 2nd Season', { Type: 'Series' });
  const seven = row('e7', 'Episode', { Type: 'Episode', IndexNumber: 7 });
  const ten = row('e10', 'Episode', { Type: 'Episode', IndexNumber: 10 });
  const una = { Type: 'Series' as const, Name: 'Unresolved' };
  assert.deepEqual(
    titleCards([s1, s2, seven, ten, seven, una, una], 'canonical').map(
      (c) => c.item
    ),
    [s1, s2, seven, ten, una, una]
  );
});

test('explicit archived lookup resolves only its requested IDs in this response', () => {
  const a = {
    Id: 'series-canonical',
    Type: 'Series' as const,
    VenaryoRequestedItemId: 'legacy',
  };
  const b = {
    Id: 'season-new',
    Type: 'Season' as const,
    VenaryoRequestedItemId: 'old-season',
  };
  const c = {
    Id: 'episode-new',
    Type: 'Episode' as const,
    VenaryoRequestedItemId: 'old-episode',
  };
  const wanted = ['legacy', 'old-season', 'old-episode'];
  const found = requestedCatalogItems([a, b, c], wanted, true);
  assert.deepEqual([...found.keys()], wanted);
  assert.equal(requestedCatalogItems([a], wanted, false).size, 0);
  assert.equal(canonicalChildId('old-season', [b], found, 'Season'), b.Id);
  assert.equal(canonicalChildId('old-episode', [c], found, 'Episode'), c.Id);
  assert.equal(canonicalChildId(c.Id, [c], undefined, 'Episode'), c.Id);
  assert.equal(canonicalChildId('old-season', [c], found, 'Season'), undefined);
  assert.equal(
    canonicalChildId('old-episode', [], found, 'Episode'),
    undefined
  );
  const conflicting = requestedCatalogItems(
    [a, { ...a, Id: 'another-work' }, a],
    wanted,
    true
  );
  assert.equal(conflicting.has('legacy'), false);
});
