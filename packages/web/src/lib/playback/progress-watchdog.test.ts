/* eslint-disable lingui/no-unlocalized-strings -- synthetic observation fixtures */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createProgressWatchdog,
  createOpeningWatchdog,
  createOpeningProgress,
  PROGRESS_STALL_MS,
  shouldReopenStalledSource,
} from './progress-watchdog.js';

const fixture = () => {
  const watch = createProgressWatchdog();
  let nowMs = 0;
  let positionMs = 2000;
  const sample = (
    advance = 0,
    eligible = true,
    elapsed = 1000,
    durationMs = 120_000
  ) => {
    nowMs += elapsed;
    positionMs += advance;
    return watch.sample({ nowMs, positionMs, durationMs, eligible });
  };
  return { sample, reset: watch.reset, rearm: watch.rearm };
};
test('a live clock with no finite duration or waiting event reports a single foreground freeze; unknown VOD stays out', () => {
  for (const live of [true, false]) {
    const w = createProgressWatchdog();
    const sample = (t: number, p: number, eligible = true) =>
      w.sample({
        nowMs: t,
        positionMs: p,
        durationMs: Infinity,
        eligible,
        live,
      });
    for (let i = 0; i < 20; i++)
      assert.equal(sample(i * 1000, 31_000), undefined);
    assert.equal(sample(20_000, 31_000), live ? 'stalled' : undefined);
    assert.equal(sample(21_000, 31_000), undefined);
    assert.equal(sample(22_000, 31_500), live ? 'resumed' : undefined);
    sample(23_000, 31_500, false);
    assert.equal(sample(60_000, 31_500), undefined);
  }
});
test('a real stationary media clock reports once after the full observed deadline', () => {
  const { sample } = fixture();
  assert.equal(sample(), undefined);
  for (let i = 0; i < PROGRESS_STALL_MS / 1000 - 1; i++)
    assert.equal(sample(), undefined);
  assert.equal(sample(), 'stalled');
  for (let i = 0; i < 25; i++) assert.equal(sample(), undefined);
  assert.equal(sample(300), 'resumed');
  for (let i = 0; i < PROGRESS_STALL_MS / 1000 - 1; i++)
    assert.equal(sample(), undefined);
  assert.equal(sample(), 'stalled');
  for (let i = 0; i < 25; i++) assert.equal(sample(), undefined);
  assert.equal(sample(300), 'resumed');
});
test('progress, even slow accumulated progress, prevents false recovery', () => {
  const { sample } = fixture();
  for (let i = 0; i < 120; i++) assert.equal(sample(40), undefined);
});
test('pause, seek, hidden page and unknown or ending duration interrupt the deadline', () => {
  for (const interruption of [
    'pause',
    'seek',
    'hidden',
    'unknown',
    'end',
    'suspend',
  ] as const) {
    const { sample, reset } = fixture();
    for (let i = 0; i < 18; i++) assert.equal(sample(), undefined);
    if (interruption === 'seek') {
      reset();
      assert.equal(sample(10_000), undefined);
    } else if (interruption === 'unknown')
      assert.equal(sample(0, true, 1000, Infinity), undefined);
    else if (interruption === 'end')
      assert.equal(sample(0, true, 1000, 2500), undefined);
    else if (interruption === 'suspend')
      assert.equal(sample(0, true, 60_000), undefined);
    else for (let i = 0; i < 30; i++) assert.equal(sample(0, false), undefined);
    for (let i = 0; i < 18; i++) assert.equal(sample(), undefined);
  }
});
test('seek or hidden-page jump cannot itself clear a reported stall', () => {
  const { sample, reset } = fixture();
  for (let i = 0; i < 20; i++) assert.equal(sample(), undefined);
  assert.equal(sample(), 'stalled');
  reset();
  assert.equal(sample(20_000), undefined);
  assert.equal(sample(200), 'resumed');
});

test('pause during recovery and resume at the same clock starts a whole fresh budget', () => {
  const { sample, rearm } = fixture();
  for (let i = 0; i < 20; i++) assert.equal(sample(), undefined);
  assert.equal(sample(), 'stalled');
  rearm();
  for (let i = 0; i < 10; i++) assert.equal(sample(0, false), undefined);
  rearm();
  for (let i = 0; i < 20; i++) assert.equal(sample(), undefined);
  assert.equal(sample(), 'stalled');
});
test('same-source opening progress requires two active continuous samples, not a seek', () => {
  const watch = createOpeningProgress();
  watch.arm();
  assert.equal(watch.sample(10, 0, 1, true), false);
  assert.equal(watch.sample(1010, 15000, 1, true), false);
  watch.reset();
  assert.equal(watch.sample(2010, 15100, 1, true), false);
  assert.equal(watch.sample(3010, 16100, 1, true), true);
  assert.equal(watch.sample(4010, 17100, 1, true), false);
  watch.arm();
  watch.cancel();
  assert.equal(watch.sample(5010, 18100, 1, true), false);
});

test('a recovery that waited for authorization cannot override a new pause, seek or recovered clock', () => {
  assert.equal(shouldReopenStalledSource(4000, 4000, 3980, false), true);
  assert.equal(shouldReopenStalledSource(4000, 4000, 4300, false), false);
  assert.equal(shouldReopenStalledSource(4000, 6000, 4000, false), false);
  assert.equal(shouldReopenStalledSource(4000, 4000, 4000, true), false);
  assert.equal(shouldReopenStalledSource(4000, 4000, NaN, false), false);
});
test('a stuck opening requires contiguous active time and resets on interruption', () => {
  const timer = createOpeningWatchdog();
  for (let n = 0; n < 20; n++)
    assert.equal(timer.sample(n * 1000, true), false);
  assert.equal(timer.sample(20000, false), false);
  for (let n = 21; n < 38; n++)
    assert.equal(timer.sample(n * 1000, true), false);
  for (let n = 60; n < 80; n++)
    assert.equal(timer.sample(n * 1000, true), false);
  assert.equal(timer.sample(80000, true), true);
  assert.equal(timer.sample(81000, true), false);
  timer.reset();
  assert.equal(timer.sample(NaN, true), false);
});
