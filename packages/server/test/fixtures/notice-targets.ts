import { it } from 'node:test';
import {
  buildContentItem,
  noticeTitleDetail,
  canonicalNoticeTarget,
  decodeItemId,
  noticeProviders,
} from '@aiostreams/core';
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

it('anchors both the picker and the actual title detail DTO to the selected descriptor, even when the addon lies', async () => {
  const ctx = {
    serverId: 'server',
    userId: 'viewer',
    uuid: 'fixture',
    listVersions: false,
    markUnaired: false,
  };
  const index = new SearchIndex();
  for (const [i, provider] of noticeProviders.entries()) {
    const id = provider === 'imdb' ? 'tt1234567' : String(i + 111);
    const external = provider === 'imdb' ? id : provider + ':' + id;
    const meta = {
      type: 'series',
      id: external,
      name: 'Conflict ' + provider,
      ids: { tmdb: '222', imdb: 'tt9999999' },
    };
    const publicDto = noticeTitleDetail(buildContentItem(ctx, meta));
    const identity = { kind: 'series', provider, id };
    assert.deepEqual(publicDto.VenaryoNoticeTarget, identity);
    // This feature never clobbers existing playback / client metadata, even if an addon disagrees.
    assert.equal((publicDto.ProviderIds as Record<string, string>).Tmdb, '222');
    assert.equal('_aio' in publicDto, false);
    const decoded = await decodeItemId(publicDto.Id);
    assert.equal(decoded?.kind, 'descriptor');
    if (decoded?.kind === 'descriptor')
      assert.deepEqual(canonicalNoticeTarget(decoded.descriptor), identity);
    index.add('test', 'scope', [meta], 1024 * 1024, Date.now() + 60000);
    assert.deepEqual(index.noticeTargets(meta.name, ['test']), [
      { ...identity, label: meta.name },
    ]);
  }
  const anime = { type: 'anime', id: 'kitsu:123', name: 'Anime' };
  for (const kind of ['movie', 'series'] as const) {
    const dto = noticeTitleDetail(
      buildContentItem(ctx, anime, { leaf: kind === 'movie' })
    );
    assert.deepEqual(dto.VenaryoNoticeTarget, {
      kind,
      provider: 'kitsu',
      id: '123',
    });
  }
  assert.equal(
    noticeTitleDetail(
      buildContentItem(ctx, { ...anime, id: 'slug', ids: { tmdb: '222' } })
    ).VenaryoNoticeTarget,
    undefined
  );
  assert.equal(
    canonicalNoticeTarget({ k: 'episode', t: 'series', i: 'tmdb:111' }),
    undefined
  );
  assert.equal(
    canonicalNoticeTarget({ k: 'series', t: 'series', i: 'tmdb:111:1:1' }),
    undefined
  );
  assert.deepEqual(
    canonicalNoticeTarget({
      k: 'series',
      t: 'series',
      i: 'tmdb:999999999999999997',
    }),
    { kind: 'series', provider: 'tmdb', id: '999999999999999997' }
  );
});
