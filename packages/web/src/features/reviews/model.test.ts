/* eslint-disable lingui/no-unlocalized-strings -- test fixtures and assertions */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  reviewTargets,
  reviewList,
  translationLanguage,
  type Review,
} from './model';

test('only looks up supported titles and enabled providers by their own IDs', () => {
  const item = {
    ProviderIds: {
      Imdb: 'tt1234567',
      Tmdb: '10',
      Trakt: '29',
      MyAnimeList: '22',
      AniList: '30',
    },
  };
  assert.deepEqual(reviewTargets({ ...item, Type: 'Episode' }, true), []);
  assert.deepEqual(reviewTargets({ ...item, Type: 'Movie' }, false), [
    { kind: 'movie', source: 'tmdb', id: '10' },
    { kind: 'movie', source: 'anilist', id: '30' },
  ]);
  assert.equal(reviewTargets({ ...item, Type: 'Movie' }, true)[1]?.id, '29');
  assert.deepEqual(
    reviewTargets(
      { Type: 'Movie', ProviderIds: { Tmdb: '', Imdb: 'tt1234567' } },
      true
    ).map((t) => t.id),
    ['tt1234567', 'tt1234567']
  );
});
test('selected anime season supersedes general anime IDs only for the right series', () => {
  const item = {
    Id: 's',
    Type: 'Series' as const,
    ProviderIds: { MyAnimeList: '21', AniList: '40' },
  };
  const season = { SeriesId: 's', ProviderIds: { AniList: '56' } };
  assert.deepEqual(reviewTargets(item, false, season), [
    { kind: 'series', source: 'anilist', id: '56' },
  ]);
  assert.deepEqual(
    reviewTargets(item, false, { ...season, SeriesId: 'other' }),
    [{ kind: 'series', source: 'anilist', id: '40' }]
  );
  assert.deepEqual(
    reviewTargets(item, false, {
      SeriesId: 's',
      ProviderIds: { MyAnimeList: '52991' },
    }),
    [{ kind: 'series', source: 'anilist', id: 'mal:52991' }]
  );
});
test('MAL-only films use AniList even if the native ID is invalid', () => {
  assert.deepEqual(
    reviewTargets(
      { Type: 'Movie', ProviderIds: { MyAnimeList: '32281', AniList: '0' } },
      false
    ),
    [{ kind: 'movie', source: 'anilist', id: 'mal:32281' }]
  );
});
test('deduplicates across pages but not sources, retains the origin page for translations', () => {
  const a: Review = {
    id: '7',
    source: 'tmdb',
    timestamp: 10,
    text: 'first',
    rating: null,
    spoiler: false,
    author: 'User',
    revision: '1',
  };
  const b: Review = { ...a, id: '8', timestamp: 30 };
  const c: Review = { ...a, source: 'anilist', timestamp: 20 };
  const pages = [
    { items: [a, b], more: true },
    { items: [a], more: false },
    undefined,
    { items: [c], more: false },
  ];
  assert.deepEqual(
    reviewList(pages, false).map((r) => r.item),
    [a, c, b]
  );
  assert.deepEqual(
    reviewList(pages, true).map((r) => r.index),
    [0, 3, 0]
  );
});
test('maps regional interface languages to translation targets', () => {
  assert.equal(translationLanguage('pt-BR'), 'pt');
  assert.equal(translationLanguage('zh-Hans'), 'zh-CN');
  assert.equal(translationLanguage('nb-NO'), 'no');
});
