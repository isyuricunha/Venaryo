/* eslint-disable lingui/no-unlocalized-strings -- synthetic title and notice fixtures */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { noticeTitleIds, noticesForTitle } from './notice-title';
import type { BaseItemDto } from './jellyfin/types';
import type { ViewerNotice } from '../features/notices/queries';

const series = (
  ids: Record<string, string>,
  extra: Partial<BaseItemDto> = {}
): BaseItemDto => ({
  Id: 'show-id',
  Type: 'Series',
  Name: 'A shared title',
  ProviderIds: ids,
  ...extra,
});

test('uses typed provider IDs of the current route, including sparse title data and anime', () => {
  const item = series({
    tmDB: '32',
    Imdb: 'tt0123456',
    MyAnimeList: '65',
    Kitsu: '44',
    AniList: '87',
    Tvdb: '1',
    AniDB: '12',
    Simkl: '33',
    Trakt: '321',
  });
  assert.deepEqual(noticeTitleIds('show-id', item), {
    kind: 'series',
    tmdb: '32',
    imdb: 'tt0123456',
    mal: '65',
    kitsu: '44',
    anilist: '87',
    tvdb: '1',
    anidb: '12',
    simkl: '33',
    trakt: '321',
  });
  for (const [dtoKey, apiKey] of [
    ['AniList', 'anilist'],
    ['AniDB', 'anidb'],
    ['TVDB', 'tvdb'],
    ['Simkl', 'simkl'],
    ['Trakt', 'trakt'],
    ['MAL', 'mal'],
  ]) {
    assert.deepEqual(
      noticeTitleIds('show-id', series({ [dtoKey]: '123' }, { Name: null })),
      { kind: 'series', [apiKey]: '123' }
    );
  }
  assert.deepEqual(
    noticeTitleIds('show-id', series({ tmdb: '32' }, { Type: 'Movie' })),
    { kind: 'movie', tmdb: '32' }
  );
  assert.equal(noticeTitleIds('different-route', item), null);
});

test('never substitutes the title name, packed item ID, episode, season or collection for a title identity', () => {
  const item = series({});
  assert.equal(noticeTitleIds('show-id', item), null);
  assert.equal(noticeTitleIds('show-id', { ...item, Id: undefined }), null);
  for (const Type of [
    'Season',
    'Episode',
    'BoxSet',
    'Person',
    'TvChannel',
  ] as const) {
    assert.equal(
      noticeTitleIds(
        'show-id',
        series({ Imdb: 'tt1234567' }, { Type, SeriesId: 'series-parent' })
      ),
      null
    );
  }
});

test('omits conflicting aliases without guessing and rejects malformed identifiers', () => {
  assert.deepEqual(
    noticeTitleIds(
      'show-id',
      series({
        Tmdb: '42',
        TMDB: '43',
        tmDb: '42',
        Kitsu: '61',
        IMDB: 'tt0000033',
      })
    ),
    { kind: 'series', kitsu: '61', imdb: 'tt0000033' }
  );
  assert.deepEqual(
    noticeTitleIds('show-id', series({ TMDB: '42', Tmdb: '42' })),
    { kind: 'series', tmdb: '42' }
  );
  assert.equal(
    noticeTitleIds(
      'show-id',
      series({
        Imdb: 'tt123456',
        Tmdb: '0042',
        Tvdb: '-5',
        AniList: '4:8',
        Kitsu: '3.2',
        Other: '123',
        constructor: '19',
      })
    ),
    null
  );
});

test('never leaks a global, read or banner settings do not hide a title notice, and pagination is deduplicated', () => {
  const wanted = {
    kind: 'series',
    provider: 'tmdb',
    id: '42',
    label: 'A title',
  } as const;
  const notice = (
    id: string,
    target: ViewerNotice['target'],
    read = false
  ) => ({ id, target, read, banner: false, revision: 1 });
  const correct = notice('allowed', wanted, true);
  const otherAlias = notice('also-allowed', {
    ...wanted,
    provider: 'anilist',
    id: '21',
  });
  const latest = { ...correct, revision: 2 };
  const pages = [
    {
      items: [
        correct,
        notice('global', null),
        notice('other-kind', { ...wanted, kind: 'movie' }),
        notice('other-provider', { ...wanted, provider: 'tvdb' }),
        notice('other-id', { ...wanted, id: '43' }),
      ],
    },
    { items: [correct, latest, otherAlias] },
  ];
  assert.deepEqual(
    noticesForTitle({ kind: 'series', tmdb: '42', anilist: '21' }, pages),
    [latest, otherAlias]
  );
  assert.equal(
    noticesForTitle({ kind: 'series', tmdb: '41' }, pages).length,
    0
  );
  assert.deepEqual(
    noticesForTitle({ kind: 'movie', tmdb: '42' }, pages).map((v) => v.id),
    ['other-kind']
  );
});
