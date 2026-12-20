/* eslint-disable lingui/no-unlocalized-strings -- synthetic tests, not UI copy */
import assert from 'node:assert/strict';
import test from 'node:test';
import { withinPlaybackQuota } from './playback-lookup-backoff.js';

const fresh = () => ({
  until: performance.now() + 30_000,
  current: () => true,
});
const quota = { status: 429, delay: 0 };
const delayFor = (e: unknown) => (e === quota ? quota.delay : undefined);

test('same lookup only retries after an explicit server cooldown', async () => {
  const called: number[] = [];
  const result = await withinPlaybackQuota(
    async () => {
      called.push(performance.now());
      if (called.length === 1) throw quota;
      return 'source-D';
    },
    () => 300,
    fresh(),
    new AbortController().signal
  );
  assert.equal(result, 'source-D');
  assert.equal(called.length, 2);
  assert.ok(called[1] - called[0] >= 299);
});

test('bounded retries even for a zero-length cooldown on every reply', async () => {
  let calls = 0;
  await assert.rejects(
    withinPlaybackQuota(
      async () => {
        calls++;
        throw quota;
      },
      delayFor,
      fresh(),
      new AbortController().signal
    ),
    (e) => e === quota
  );
  assert.equal(calls, 3);
});

test('no new request after cancellation or a manual handoff', async () => {
  for (const cancel of [true, false]) {
    const controller = new AbortController();
    const reason = new Error('left item');
    let calls = 0,
      owns = true;
    const result = withinPlaybackQuota(
      async () => {
        calls++;
        throw quota;
      },
      delayFor,
      { ...fresh(), current: () => owns },
      controller.signal
    );
    setTimeout(() => {
      owns = false;
      if (cancel) controller.abort(reason);
    }, 25);
    await assert.rejects(result, (e) => e === (cancel ? reason : quota));
    assert.equal(calls, 1);
  }
});

test('an absent/invalid cooldown or exhausted deadline cannot start another query', async () => {
  for (const delay of [undefined, -1, Infinity, NaN, 6000]) {
    let calls = 0;
    await assert.rejects(
      withinPlaybackQuota(
        async () => {
          calls++;
          throw quota;
        },
        () => delay,
        { ...fresh(), until: performance.now() + 100 },
        new AbortController().signal
      ),
      (e) => e === quota
    );
    assert.equal(calls, 1);
  }
});

test('a late timer does not dispatch; other errors are not quota', async () => {
  let calls = 0,
    checks = 0;
  await assert.rejects(
    withinPlaybackQuota(
      async () => {
        calls++;
        throw quota;
      },
      delayFor,
      {
        ...fresh(),
        get until() {
          return checks++ ? 0 : performance.now() + 30_000;
        },
      },
      new AbortController().signal
    ),
    (e) => e === quota
  );
  assert.equal(calls, 1);
  const unrelated = new Error('refused');
  await assert.rejects(
    withinPlaybackQuota(
      async () => {
        calls++;
        throw unrelated;
      },
      delayFor,
      fresh(),
      new AbortController().signal
    ),
    (e) => e === unrelated
  );
  assert.equal(calls, 2);
});
