/* eslint-disable lingui/no-unlocalized-strings -- fixture values */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  publicTitleUrl,
  sharedTitleTarget,
  catalogTitleId,
  catalogTitleUrl,
  sharedAppTitle,
  sharedAppTitleMatches,
} from './public-title.js';
test('public share links carry only the canonical public title identity', () => {
  const item = {
    Type: 'Movie',
    ProviderIds: { Imdb: 'tt0133093', Tmdb: '123' },
    Id: 'private',
    UserData: { secret: 'fixture' },
  };
  assert.equal(
    publicTitleUrl('https://public.example.test', item),
    'https://public.example.test/title/movie/tt0133093'
  );
  assert.equal(
    publicTitleUrl('https://public.example.test', { ...item, Type: 'Episode' }),
    undefined
  );
  assert.equal(
    publicTitleUrl('https://public.example.test', {
      ...item,
      ProviderIds: { Imdb: null },
    }),
    undefined
  );
  assert.equal(
    publicTitleUrl('https://public.example.test', {
      ...item,
      ProviderIds: { Imdb: 'tt00000001' },
    }),
    undefined
  );
  for (const base of [
    'https://user:secret@public.example.test',
    'https://public.example.test/jellyfin/u/private',
    'javascript:alert(1)',
    'https://public.example.test/?secret=1',
  ])
    assert.equal(publicTitleUrl(base, item), undefined);
});
test('the login return target is a single packed IMDb title, never a URL or player command', () => {
  for (const id of [
    'a111010000000207e5ffffffff000000',
    'a121020000000e6b33ffffffff000000',
  ])
    assert.equal(sharedTitleTarget('?venaryoTitle=' + id), id);
  for (const target of [
    'https://bad.example',
    '/play/secret',
    'a64101000000020731ffffffff000000',
    'a14101000000020731ffffffff000000',
    'a111010000000207e5ffffffff000000&venaryoTitle=x',
  ])
    assert.equal(sharedTitleTarget('?venaryoTitle=' + target), undefined);
});

test('catalog links contain only a server-issued snapshot token', () => {
  const id = 'b27e2f1f7c6719814948d7eb75fc4da0';
  const origin = 'https://public.example.test';
  const token = 'a'.repeat(64);
  assert.equal(catalogTitleId({ Type: 'Series', Id: id }), id);
  assert.equal(catalogTitleId({ Type: 'Episode', Id: id }), undefined);
  assert.equal(
    catalogTitleUrl(origin, token),
    origin + '/title/catalog/' + token
  );
  assert.equal(catalogTitleUrl(origin, '../play'), undefined);
  assert.equal(sharedTitleTarget('?venaryoTitle=' + id), id);
});

test('native shared links carry one canonical title and exact origin only', () => {
  const origin = 'https://public.example.test:9443';
  for (const itemId of [
    'a111010000000207e5ffffffff000000',
    'a121020000000e6b33ffffffff000000',
    'b27e2f1f7c6719814948d7eb75fc4da0',
  ]) {
    assert.deepEqual(
      sharedAppTitle(
        `aiostreams://item/${itemId}?server=${encodeURIComponent(origin)}&shared=1`
      ),
      { itemId, origin }
    );
  }
});

test('native shares cannot specify accounts, episodes, redirects or playback', () => {
  const itemId = 'a111010000000207e5ffffffff000000';
  const item = `aiostreams://item/${itemId}?`;
  const server = 'server=' + encodeURIComponent('https://public.example.test');
  for (const raw of [
    item + server,
    item + server + '&shared=0',
    item + server + '&shared=1&shared=1',
    item + server + '&shared=1&' + server,
    item + server + '&shared=1&episode=private',
    item + server + '&shared=1&token=private',
    item + server + '&shared=1#fragment',
    item.replace('/item/', '/play/') + server + '&shared=1',
    item.replace(itemId, 'f'.repeat(32)) + server + '&shared=1',
    item.replace(itemId, 'a111010000000207e500000002000003') +
      server +
      '&shared=1',
    ...[
      'javascript:alert(1)',
      'https://user:secret@public.example.test',
      'https://public.example.test/jellyfin/u/private',
      'https://public.example.test?secret=1',
      'https://public.example.test#fragment',
      'https://public.example.test/',
      'https://public.example.test:443',
      ' https://public.example.test',
    ].map(
      (value) => item + 'server=' + encodeURIComponent(value) + '&shared=1'
    ),
  ]) {
    assert.equal(sharedAppTitle(raw), undefined, raw);
  }
});

test('native shares stay on the selected mount and cannot cross origins or API paths', () => {
  const origin = 'https://public.example.test';
  const title = { itemId: 'a111010000000207e5ffffffff000000', origin };
  for (const path of [
    '/jellyfin',
    '/jellyfin/u/stream',
    '/jellyfin/p/test1234/',
    '/jellyfin/11111111-2222-4333-8444-555555555555/fixture',
  ])
    assert.equal(sharedAppTitleMatches(title, origin + path), true, path);
  for (const base of [
    origin,
    origin + '/another/jellyfin',
    origin + '/jellyfin/u/stream/web/',
    origin + '/jellyfin/other/path',
    origin + '/jellyfin/u/stream?other=1',
    origin + '/jellyfin/p/test1234#fragment',
    'http://public.example.test/jellyfin',
    'https://public.example.test:9443/jellyfin',
    'https://public.example.test.other.invalid/jellyfin',
    'https://user:secret@public.example.test/jellyfin',
  ])
    assert.equal(sharedAppTitleMatches(title, base), false, base);
});
