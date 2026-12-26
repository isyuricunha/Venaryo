/* eslint-disable lingui/no-unlocalized-strings -- synthetic title and notice fixtures */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { noticeTitleIds, noticesForTitle } from './notice-title';
import type { BaseItemDto } from './jellyfin/types';
import type { ViewerNotice } from '../features/notices/queries';

type TitleFixture = BaseItemDto & { VenaryoNoticeTarget?: unknown };

function series(
  target?: unknown,
  extra: Partial<TitleFixture> = {}
): TitleFixture {
  return {
    Id: 'show-id',
    Type: 'Series',
    Name: 'A shared title',
    VenaryoNoticeTarget: target,
    ...extra,
  };
}

test('uses the descriptor-derived target of the current route in all supported namespaces, including no-meta and anime', () => {
  for (const [provider, id] of [
    ['imdb', 'tt0123456'],
    ['tmdb', '32'],
    ['mal', '65'],
    ['kitsu', '44'],
    ['anilist', '87'],
    ['tvdb', '1'],
    ['anidb', '12'],
    ['simkl', '33'],
    ['trakt', '321'],
  ]) {
    const target = { kind: 'series', provider, id };
    const item = series(target, { Name: null });
    assert.deepEqual(noticeTitleIds('show-id', item), {
      kind: 'series',
      [provider]: id,
    });
    assert.equal(noticeTitleIds('different-route', item), null);
  }
  assert.deepEqual(
    noticeTitleIds(
      'show-id',
      series({ kind: 'movie', provider: 'tmdb', id: '32' }, { Type: 'Movie' })
    ),
    { kind: 'movie', tmdb: '32' }
  );
});

test('never falls back to the catalog provider map, the title name or packed item ID', () => {
  const item = series(undefined, {
    ProviderIds: { Imdb: 'tt1234567', Tmdb: '222' },
  });
  assert.equal(noticeTitleIds('show-id', item), null);
  assert.equal(noticeTitleIds('show-id', { ...item, Id: undefined }), null);
});

test('the descriptor wins over conflicting enrichment and does not leak into a different provider namespace', () => {
  const item = series(
    { kind: 'series', provider: 'tmdb', id: '111' },
    {
      ProviderIds: {
        Tmdb: '222',
        TMDB: '333',
        Imdb: 'tt1234567',
        AniList: '111',
      },
    }
  );
  const ids = noticeTitleIds('show-id', item)!;
  assert.deepEqual(ids, { kind: 'series', tmdb: '111' });
  const notice = (
    id: string,
    provider: 'tmdb' | 'anilist' | 'imdb',
    targetId: string
  ) => ({
    id,
    revision: 1,
    target: {
      kind: 'series' as const,
      provider,
      id: targetId,
      label: 'A shared title',
    },
  });
  assert.deepEqual(
    noticesForTitle(ids, [
      {
        items: [
          notice('valid', 'tmdb', '111'),
          notice('wrong-enrichment', 'tmdb', '222'),
          notice('wrong-provider', 'anilist', '111'),
          notice('unverified-alias', 'imdb', 'tt1234567'),
        ],
      },
    ]).map((n) => n.id),
    ['valid']
  );
});

test('rejects untrusted identifiers, unsupported media and inconsistent content kinds', () => {
  const target = { kind: 'series', provider: 'imdb', id: 'tt1234567' };
  for (const Type of [
    'Movie',
    'Season',
    'Episode',
    'BoxSet',
    'Person',
    'TvChannel',
  ] as const) {
    assert.equal(
      noticeTitleIds(
        'show-id',
        series(target, { Type, SeriesId: 'series-parent' })
      ),
      null
    );
  }
  for (const [provider, id] of [
    ['imdb', 'tt123456'],
    ['imdb', 'tt1234567:1:1'],
    ['tmdb', '0042'],
    ['tmdb', '-5'],
    ['tvdb', 42],
    ['anilist', '4:8'],
    ['kitsu', '3.2'],
    ['other', '123'],
    ['constructor', '19'],
    ['tmdb', ' 42'],
  ]) {
    assert.equal(
      noticeTitleIds('show-id', series({ kind: 'series', provider, id })),
      null
    );
  }
  assert.equal(noticeTitleIds('show-id', series('invalid')), null);
  assert.equal(noticeTitleIds('show-id', series(null)), null);
});

test('global, read or banner settings do not leak into title notices, and pagination prefers the latest revision', () => {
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
    { items: [correct, latest] },
  ];
  assert.deepEqual(noticesForTitle({ kind: 'series', tmdb: '42' }, pages), [
    latest,
  ]);
  assert.equal(
    noticesForTitle({ kind: 'series', tmdb: '41' }, pages).length,
    0
  );
  assert.deepEqual(
    noticesForTitle({ kind: 'movie', tmdb: '42' }, pages).map((v) => v.id),
    ['other-kind']
  );
});
