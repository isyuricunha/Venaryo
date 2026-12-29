import assert from 'node:assert/strict';
import { test } from 'node:test';
import { androidTvPolicy } from './android-tv';

test('only the dedicated Android TV bridge opts in', () => {
  for (const bridge of [
    undefined,
    { protocol: 2, platform: 'android', tv: true },
    { protocol: 2, platform: 'android', tvEdition: false },
    { protocol: 2, platform: 'windows', tvEdition: true },
    { protocol: 1, platform: 'android', tvEdition: true },
  ])
    assert.equal(androidTvPolicy(bridge), null);
});

test('unknown memory is low; 1–2 GB profile has conservative browsing budgets', () => {
  const low = androidTvPolicy({
    protocol: 2,
    platform: 'android',
    tvEdition: true,
    lowMemory: true,
  });
  const unknown = androidTvPolicy({
    protocol: 2,
    platform: 'android',
    tvEdition: true,
  });
  const standard = androidTvPolicy({
    protocol: 2,
    platform: 'android',
    tvEdition: true,
    lowMemory: false,
  });
  assert.ok(low && standard);
  assert.equal(unknown, low);
  assert.ok(low.artworkWidth < standard.artworkWidth);
  assert.ok(low.inactiveQueries < standard.inactiveQueries);
  assert.ok(low.diskCacheMb < standard.diskCacheMb);
  assert.ok(low.pageSize < standard.pageSize);
  assert.ok(low.rowMargin < standard.rowMargin);
});
