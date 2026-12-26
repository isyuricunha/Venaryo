import { it } from 'node:test';
import assert from 'node:assert/strict';
import { SearchIndex } from '../../src/routes/jellyfin/search-index.js';
it('keeps catalog matching by type and identity, with distinct homonyms, dates and no private lookup fields', () => {
  const idx = new SearchIndex(),
    expiry = Date.now() + 60000,
    common = {
      name: 'Harry Potter',
      poster: 'https://example.invalid/private',
      releaseInfo: '2027',
      id: 'tt1234567',
    };
  idx.add(
    'chosen',
    'scope',
    [
      { ...common, type: 'movie' },
      { ...common, type: 'series', id: 'tt7654321', releaseInfo: '2030' },
      { ...common, type: 'movie', id: 'slug-without-stable-id' },
      { ...common, type: 'anime', id: 'kitsu:123' },
    ],
    1024 * 1024,
    expiry
  );
  idx.add(
    'disabled',
    'other',
    [{ ...common, id: 'tt3333333', type: 'movie' }],
    1024 * 1024,
    expiry
  );
  assert.deepEqual(idx.noticeTargets('Potter', ['chosen']), [
    {
      kind: 'movie',
      provider: 'imdb',
      id: 'tt1234567',
      label: 'Harry Potter',
      year: 2027,
    },
    {
      kind: 'series',
      provider: 'imdb',
      id: 'tt7654321',
      label: 'Harry Potter',
      year: 2030,
    },
  ]);
  assert.deepEqual(idx.noticeTargets('Harry', ['chosen'], expiry), []);
});
