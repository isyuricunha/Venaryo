/* eslint-disable lingui/no-unlocalized-strings -- synthetic tests, not UI copy */
import test from 'node:test';
import assert from 'node:assert/strict';
import { rank, seedTitles, type Signal } from './rank';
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
