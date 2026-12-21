/* eslint-disable lingui/no-unlocalized-strings -- synthetic observation fixtures */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createProgressWatchdog,
  createOpeningWatchdog,
  createStalledReopenBudget,
  createOpeningProgress,
  canDispatchOpening,
  nativeHlsIdleLimit,
  createHlsRequestProgress,
  OPENING_HARD_LIMIT_MS,
  NATIVE_HLS_UNOBSERVED_MS,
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
test('a running reopen has one budget, excluding deliberate pause time', () => {
  const budget = createStalledReopenBudget(100, false);
  assert.equal(budget.until(), 38_100);
  budget.setPaused(true, 8_100);
  budget.setPaused(true, 100_000);
  assert.equal(budget.until(), undefined);
  budget.setPaused(false, 150_000);
  budget.setPaused(false, 150_200);
  assert.equal(budget.until(), 180_000);
  assert.equal(canDispatchOpening(budget.until(), 179_999), true);
  assert.equal(canDispatchOpening(budget.until(), 180_000), false);
});

test('a direct-to-transcode handoff inherits the manual seek and deadline, even for a seek to zero', () => {
  const direct = { reopening: createStalledReopenBudget(100, false) };
  assert.equal(direct.reopening.userPositionMs, undefined);
  direct.reopening.recordUserSeek(8_300);
  const transcode = { reopening: direct.reopening };
  assert.equal(transcode.reopening.userPositionMs, 8_300);
  assert.equal(transcode.reopening.until(), 38_100);
  transcode.reopening.recordUserSeek(0);
  assert.equal(direct.reopening.userPositionMs, 0);
  assert.equal(canDispatchOpening(transcode.reopening.until(), 38_100), false);
  assert.notEqual(transcode.reopening.userPositionMs, undefined);
  const nextSource = createStalledReopenBudget(40_000, false);
  assert.equal(nextSource.userPositionMs, undefined);
  assert.equal(nextSource.until(), 78_000);
});

test('a reopen already paused starts its clock at the first explicit resume', () => {
  const budget = createStalledReopenBudget(100, true);
  assert.equal(budget.until(), undefined);
  budget.setPaused(false, 70_000);
  assert.equal(budget.until(), 108_000);
});

test('a stuck opening requires contiguous active time and resets on interruption', () => {
  const timer = createOpeningWatchdog(100_000);
  for (let n = 0; n < 20; n++)
    assert.equal(timer.sample(n * 1000, true), undefined);
  assert.equal(timer.sample(20000, false), undefined);
  for (let n = 21; n < 38; n++)
    assert.equal(timer.sample(n * 1000, true), undefined);
  for (let n = 60; n < 80; n++)
    assert.equal(timer.sample(n * 1000, true), undefined);
  assert.equal(timer.sample(80000, true), 'idle');
  assert.equal(timer.sample(81000, true), undefined);
  timer.reset();
  assert.equal(timer.sample(NaN, true), undefined);
});

test('unobservable native HLS gets bounded grace without treating silence as movement', () => {
  const timer = createOpeningWatchdog(OPENING_HARD_LIMIT_MS);
  for (let now = 0; now < NATIVE_HLS_UNOBSERVED_MS; now += 1000)
    assert.equal(timer.sample(now, true, NATIVE_HLS_UNOBSERVED_MS), undefined);
  assert.equal(
    timer.sample(NATIVE_HLS_UNOBSERVED_MS, true, NATIVE_HLS_UNOBSERVED_MS),
    'idle'
  );
  assert.equal(
    timer.sample(OPENING_HARD_LIMIT_MS, true, NATIVE_HLS_UNOBSERVED_MS),
    'deadline'
  );
});

test('opening activity grants a new idle window but never pushes the original deadline', () => {
  const timer = createOpeningWatchdog(OPENING_HARD_LIMIT_MS);
  for (let now = 0; now < OPENING_HARD_LIMIT_MS; now += 1000) {
    if (now % 2000 === 0) assert.equal(timer.activity(now), true);
    assert.equal(timer.sample(now, true), undefined);
  }
  timer.reset(); // Native rescheduling or user interaction cannot renew the cap.
  assert.equal(timer.activity(OPENING_HARD_LIMIT_MS), false);
  assert.equal(timer.sample(OPENING_HARD_LIMIT_MS, false), undefined);
  assert.equal(timer.sample(OPENING_HARD_LIMIT_MS + 1000, true), 'deadline');
  assert.equal(timer.sample(OPENING_HARD_LIMIT_MS + 2000, true), undefined);
});

test('a named answer or grant must still own time when completed, even if it started earlier', async () => {
  const expires = 250;
  let requests = 0;
  const load = (now: number, automatic = true) => {
    if (!canDispatchOpening(automatic ? expires : undefined, now)) return;
    requests++;
  };
  assert.equal(canDispatchOpening(expires, 249), true);
  await Promise.resolve();
  load(250);
  load(251);
  assert.equal(requests, 0);
  load(251, false);
  assert.equal(requests, 1);
  assert.equal(canDispatchOpening(NaN, 251), false);
});

test('a native HLS source returns to ordinary idle time after real activity or an explicit stall', () => {
  assert.equal(nativeHlsIdleLimit(false, false), NATIVE_HLS_UNOBSERVED_MS);
  assert.equal(nativeHlsIdleLimit(true, false), PROGRESS_STALL_MS);
  assert.equal(nativeHlsIdleLimit(false, true), PROGRESS_STALL_MS);
  const timer = createOpeningWatchdog(OPENING_HARD_LIMIT_MS);
  timer.sample(0, true, nativeHlsIdleLimit(false, false));
  timer.activity(5000);
  for (let now = 6000; now < 25000; now += 1000)
    assert.equal(
      timer.sample(now, true, nativeHlsIdleLimit(true, false)),
      undefined
    );
  assert.equal(
    timer.sample(25000, true, nativeHlsIdleLimit(true, false)),
    'idle'
  );
});

test('later HLS part transfers prove progress even when the earlier request did not reopen a fragment', () => {
  const live = createHlsRequestProgress();
  const firstPart = live.start('main', {});
  const audio = live.start('audio', {});
  assert.equal(firstPart.observe(30, true, 206), true);
  assert.equal(audio.observe(12, true, 200), true);

  const nextPart = live.start('main', {});
  assert.equal(firstPart.observe(90, true, 200), false);
  firstPart.end();
  assert.equal(nextPart.observe(0, true, 200), false);
  assert.equal(nextPart.observe(25, false, 200), false);
  assert.equal(nextPart.observe(25, true, 403), false);
  assert.equal(nextPart.observe(25, true, 200), true);
  assert.equal(nextPart.observe(25, true, 200), false);
  nextPart.end();
  assert.equal(nextPart.observe(50, true, 200), false);
  assert.equal(audio.observe(24, true, 206), true);
});

test('slowly delivered HTTP error bodies do not renew HLS startup', () => {
  const timer = createOpeningWatchdog(OPENING_HARD_LIMIT_MS);
  const requests = createHlsRequestProgress();
  const success = requests.start('main', {});
  assert.equal(timer.sample(0, true), undefined);
  const lastValidAt = 3000;
  if (success.observe(1024, true, 206)) timer.activity(lastValidAt);
  success.end();

  const denied = requests.start('main', {});
  for (let now = 4000; now <= lastValidAt + PROGRESS_STALL_MS; now += 1000) {
    if (denied.observe(now * 10, true, 403)) timer.activity(now);
    assert.equal(
      timer.sample(now, true),
      now === lastValidAt + PROGRESS_STALL_MS ? 'idle' : undefined
    );
  }
  denied.end();
  assert.equal(
    requests.start('main', {}).observe(512, true, Number.NaN),
    false
  );
});

test('a transfer that stops gets a full idle window after its last progress', () => {
  const timer = createOpeningWatchdog(OPENING_HARD_LIMIT_MS);
  const last = 11_000;
  timer.sample(0, true);
  for (let now = 1000; now < last + PROGRESS_STALL_MS; now += 1000) {
    if (now <= last) timer.activity(now);
    assert.equal(timer.sample(now, true), undefined);
  }
  assert.equal(timer.sample(last + PROGRESS_STALL_MS, true), 'idle');
});
