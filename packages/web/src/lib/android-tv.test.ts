/* eslint-disable lingui/no-unlocalized-strings -- test fixtures and assertion descriptions */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { androidTvPolicy, sharedRowVisibility } from './android-tv';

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

test('late horizontal cards share their shelf visibility with a non-null parent scroller', () => {
  const outer = { name: 'outer' };
  const row = { name: 'row' };
  const observed: Array<{
    target: typeof row;
    root: typeof outer | null;
    notify(value: boolean): void;
  }> = [];
  let stopped = 0;
  const subscribe = sharedRowVisibility<typeof row>((target, root, notify) => {
    observed.push({ target, root, notify });
    return () => {
      stopped++;
    };
  });
  const first: boolean[] = [];
  const late: boolean[] = [];
  const stopFirst = subscribe(row, outer, (state) => first.push(state));
  observed[0].notify(true);
  const stopLate = subscribe(row, outer, (state) => late.push(state));
  assert.equal(observed.length, 1, 'a shelf is observed only once');
  assert.equal(observed[0].target, row);
  assert.equal(observed[0].root, outer);
  assert.deepEqual(first, [false, true]);
  assert.deepEqual(
    late,
    [true],
    'a card reached much later inherits vertical visibility'
  );
  observed[0].notify(false);
  assert.deepEqual(late, [true, false]);
  stopFirst();
  assert.equal(stopped, 0);
  stopLate();
  assert.equal(stopped, 1);
});
