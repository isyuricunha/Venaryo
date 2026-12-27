/* eslint-disable lingui/no-unlocalized-strings -- synthetic tests, not UI copy */
import test from 'node:test';
import assert from 'node:assert/strict';
import { rank, seedTitles, trendingIds, type Signal } from './rank';
import type { BaseItemDto } from '../../lib/jellyfin/types';

const movie = (Id: string, genre: string, minutes = 30): BaseItemDto => ({
  Id,
  Type: 'Movie',
  Genres: [genre],
  RunTimeTicks: minutes * 600000000,
});
const signals: Signal[] = [
  { item: '1', reaction: 'like', followed: null },
  { item: '2', reaction: 'hide', followed: null },
  { item: '3', reaction: 'dislike', followed: null },
];
const suggestions = {
  history: [{ id: '2', played: true, dropped: false, at: 1000 }],
  trending: ['4'],
};
test('explicit feedback overrides history and hidden titles never seed recommendations', () => {
  assert.deepEqual(seedTitles(signals, suggestions), [
    ['1', 4],
    ['3', -3],
  ]);
});
test('hydrates eligible trending titles outside catalog heads in popularity order, once and within budget', () => {
  const favorites = [
    '1',
    '2',
    '3',
    'viewed',
    'fifth-library',
    'fifth-library',
    ...Array.from({ length: 24 }, (_, i) => `other-${i}`),
  ];
  const suggestions = {
    history: [{ id: 'viewed', at: 1, played: true, dropped: false }],
    trending: favorites,
  };
  const ids = trendingIds(signals, suggestions);
  assert.deepEqual(ids, [
    'fifth-library',
    ...Array.from({ length: 11 }, (_, i) => `other-${i}`),
  ]);
  // A first-time viewer has no seeds and this title is outside the first catalog pages.
  const heads = [movie('catalog-head', 'Drama')];
  const recommendations = (items: BaseItemDto[]) =>
    rank(items, signals, suggestions, [], new Set(), 0, 12);
  assert.deepEqual(recommendations(heads), []);
  assert.equal(
    recommendations([...heads, movie(ids[0], 'Comedy')])[0]?.Id,
    'fifth-library'
  );
});

test('scores cast, genre and popularity while respecting time, feedback and duplicates', () => {
  const cast = [{ Type: 'Actor' as const, Name: 'Alice' }];
  const candidates = [
    movie('2', 'Drama'),
    movie('4', 'Comedy'),
    movie('5', 'Drama'),
    movie('5', 'Drama'),
    movie('6', 'Drama', 80),
    { ...movie('7', 'Drama'), People: cast },
    movie('8', 'Horror'),
    { ...movie('9', 'Drama'), UserData: { Key: '9', Played: true } },
  ];
  const result = rank(
    candidates,
    signals,
    suggestions,
    [
      [{ ...movie('1', 'Drama'), People: cast }, 4],
      [movie('3', 'Horror'), -3],
    ],
    new Set(),
    30,
    12
  );
  assert.deepEqual(
    result.map((i) => i.Id),
    ['7', '5', '4']
  );
});

test('the recommendations cutoff is inclusive; Any length keeps unknown and long titles', () => {
  const short = movie('half-hour', 'Drama', 30);
  const over = {
    ...movie('longer', 'Drama', 30),
    RunTimeTicks: short.RunTimeTicks! + 10_000_000,
  };
  const unknown = { ...movie('unknown', 'Drama'), RunTimeTicks: undefined };
  const candidates = [over, unknown, short];
  const ids = new Set(candidates.map((c) => c.Id!));
  const ranked = (limit: number) =>
    rank(candidates, [], { history: [], trending: [] }, [], ids, limit, 12).map(
      (c) => c.Id
    );
  assert.deepEqual(ranked(0), ['longer', 'unknown', 'half-hour']);
  assert.deepEqual(ranked(30), ['half-hour']);
  assert.deepEqual(ranked(60), ['longer', 'half-hour']);
});
