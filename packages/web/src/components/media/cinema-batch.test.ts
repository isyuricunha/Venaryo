/* eslint-disable lingui/no-unlocalized-strings -- test fixtures and assertions */
import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import {
  CinemaBatch,
  cinemaMovieId,
  cinemaExpiresAt,
  cinemaFreshFor,
  CINEMA_NEGATIVE_FRESH_MS,
  CINEMA_FRESH_MS,
} from './cinema-batch';

const signal = () => new AbortController().signal;
const active = {
  until: Date.UTC(2027, 0, 31),
  release: { date: '2027-01-31', format: 'digital' as const },
};

test('searches only eligible movies and falls back to a valid IMDb ID', () => {
  const providers = { Tmdb: '9', Imdb: 'tt1234567' };
  assert.equal(cinemaMovieId({ Type: 'Movie', ProviderIds: providers }), '9');
  assert.equal(
    cinemaMovieId({ Type: 'Series', ProviderIds: providers }),
    undefined
  );
  assert.equal(
    cinemaMovieId({
      Type: 'Movie',
      ProviderIds: { Tmdb: 'x', Imdb: 'tt1234567' },
    }),
    'tt1234567'
  );
  assert.equal(
    cinemaMovieId({
      Type: 'Movie',
      ProviderIds: { Tmdb: 'tt1234567', Imdb: '42' },
    }),
    undefined
  );
  assert.equal(
    cinemaMovieId(
      { Type: 'Movie', ProductionYear: 2020, ProviderIds: providers },
      2026
    ),
    undefined
  );
  assert.equal(
    cinemaMovieId(
      {
        Type: 'Movie',
        ProductionYear: 2020,
        PremiereDate: '2026-12-28',
        ProviderIds: providers,
      },
      2026
    ),
    '9'
  );
});

test('a positive result expires at the scheduled release or the age of the last valid evidence', () => {
  const now = Date.UTC(2026, 11, 1);
  assert.equal(cinemaExpiresAt(active, now), now + CINEMA_FRESH_MS);
  assert.equal(cinemaExpiresAt(active, active.until - 50), active.until);
  assert.equal(cinemaExpiresAt(null, now), 0);
});

test('48 different visible movies require six batches, never more than two in flight', async () => {
  let inFlight = 0;
  let peak = 0;
  const batches: string[][] = [];
  const queue = new CinemaBatch(async (ids) => {
    inFlight++;
    peak = Math.max(peak, inFlight);
    batches.push(ids);
    await wait(5);
    inFlight--;
    return Object.fromEntries(ids.map((id) => [id, null]));
  });
  const results = await Promise.all(
    Array.from({ length: 48 }, (_, i) => queue.lookup(String(i + 1), signal()))
  );
  assert.deepEqual(results, Array(48).fill(null));
  assert.equal(peak, 2);
  assert.equal(batches.length, 6);
  assert.ok(batches.every((ids) => ids.length === 8));
  assert.equal(new Set(batches.flat()).size, 48);
});

test('coalesces repeated IDs, and a missing key is not a confirmed negative', async () => {
  const idsSeen: string[][] = [];
  const queue = new CinemaBatch(async (ids) => {
    idsSeen.push(ids);
    return idsSeen.length === 1
      ? {
          '1': null,
          '2': active,
          '4': {
            ...active,
            release: { date: '2027-02-31', format: 'digital' },
          },
        }
      : { '3': active };
  });
  const result = await Promise.allSettled(
    ['1', '2', '2', '3', '4'].map((id) => queue.lookup(id, signal()))
  );
  assert.deepEqual(
    result.map((r) => r.status),
    ['fulfilled', 'fulfilled', 'fulfilled', 'rejected', 'rejected']
  );
  assert.deepEqual(result[1], { status: 'fulfilled', value: active });
  assert.deepEqual(idsSeen, [['1', '2', '3', '4']]);
  assert.deepEqual(await queue.lookup('3', signal()), active);
});

test('navigation cancels work not yet started without disturbing a visible sibling', async () => {
  const controller = new AbortController();
  const idsSeen: string[][] = [];
  const queue = new CinemaBatch(async (ids) => {
    idsSeen.push(ids);
    return { b: active };
  });
  const canceled = assert.rejects(queue.lookup('a', controller.signal), {
    name: 'AbortError',
  });
  const shown = queue.lookup('b', signal());
  controller.abort();
  await canceled;
  assert.deepEqual(await shown, active);
  assert.deepEqual(idsSeen, [['b']]);
});

test('an in-flight batch aborts only after all readers leave', async () => {
  const first = new AbortController();
  const second = new AbortController();
  const started = Promise.withResolvers<AbortSignal>();
  const done = Promise.withResolvers<void>();
  const queue = new CinemaBatch((_ids, signal) => {
    started.resolve(signal);
    return new Promise((_resolve, reject) =>
      signal.addEventListener(
        'abort',
        () => {
          reject(new Error('aborted'));
          done.resolve();
        },
        { once: true }
      )
    );
  });
  const results = Promise.allSettled([
    queue.lookup('a', first.signal),
    queue.lookup('b', second.signal),
  ]);
  const transport = await started.promise;
  first.abort();
  assert.equal(transport.aborted, false);
  second.abort();
  await done.promise;
  assert.ok(transport.aborted);
  assert.deepEqual(
    (await results).map((r) => r.status),
    ['rejected', 'rejected']
  );
});

test('a network outage drains the queue and further cards do not retry the same outage', async () => {
  let calls = 0;
  const queue = new CinemaBatch(async () => {
    calls++;
    throw new Error('offline');
  });
  const requests = Array.from({ length: 40 }, (_, i) =>
    queue.lookup(String(i), signal())
  );
  assert.ok(
    (await Promise.allSettled(requests)).every((r) => r.status === 'rejected')
  );
  await assert.rejects(queue.lookup('new', signal()));
  assert.equal(calls, 2);
});

test('an unresponsive provider cannot occupy a batch slot indefinitely', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let received: AbortSignal | undefined;
  const queue = new CinemaBatch((_ids, signal) => {
    received = signal;
    return new Promise((_resolve, reject) =>
      signal.addEventListener('abort', () => reject(new Error('timeout')))
    );
  });
  const failed = assert.rejects(queue.lookup('late', signal()));
  t.mock.timers.tick(25);
  assert.equal(received?.aborted, false);
  t.mock.timers.tick(20_000);
  await failed;
  assert.ok(received?.aborted);
});

for (const [label, answer] of [
  ['malformed', { 1: { until: -1 }, 9: false }],
  ['array', [active]],
] as const) {
  test(`an entirely ${label} HTTP 200 batch pauses the queue and can recover`, async (t) => {
    t.mock.timers.enable({
      apis: ['setTimeout', 'Date'],
      now: new Date('2026-12-29'),
    });
    let calls = 0;
    let recovered = false;
    const queue = new CinemaBatch(async (ids) => {
      calls++;
      return recovered
        ? Object.fromEntries(ids.map((id) => [id, active]))
        : answer;
    });
    const failed = Promise.allSettled(
      Array.from({ length: 48 }, (_, i) =>
        queue.lookup(String(i + 1), signal())
      )
    );
    t.mock.timers.tick(25);
    assert.ok((await failed).every((r) => r.status === 'rejected'));
    assert.equal(calls, 2);
    await assert.rejects(queue.lookup('1', signal()));
    t.mock.timers.tick(29_999);
    await assert.rejects(queue.lookup('1', signal()));
    assert.equal(calls, 2);
    recovered = true;
    t.mock.timers.tick(1);
    const resumed = queue.lookup('1', signal());
    t.mock.timers.tick(25);
    assert.deepEqual(await resumed, active);
    assert.equal(calls, 3);
  });
}

test('a confirmed negative or positive reply keeps partial successes and does not open the breaker', async () => {
  const calls: string[][] = [];
  const queue = new CinemaBatch(async (ids) => {
    calls.push(ids);
    return calls.length === 1 ? { a: null, b: active } : { c: active };
  });
  const first = await Promise.allSettled(
    ['a', 'b', 'c'].map((id) => queue.lookup(id, signal()))
  );
  assert.deepEqual(first.slice(0, 2), [
    { status: 'fulfilled', value: null },
    { status: 'fulfilled', value: active },
  ]);
  assert.equal(first[2]?.status, 'rejected');
  assert.deepEqual(await queue.lookup('c', signal()), active);
  assert.equal(calls.length, 2);
});

test('successes survive an inconclusive response and remaining batches complete', async () => {
  let calls = 0;
  const first = Promise.withResolvers<unknown>();
  const second = Promise.withResolvers<unknown>();
  const started = Promise.withResolvers<void>();
  const queue = new CinemaBatch(async () => {
    if (++calls === 1) return first.promise;
    if (calls === 2) {
      started.resolve();
      return second.promise;
    }
    return Object.fromEntries(
      Array.from({ length: 8 }, (_, i) => [String(17 + i), active])
    );
  });
  const results = Promise.allSettled(
    Array.from({ length: 24 }, (_, i) => queue.lookup(String(i + 1), signal()))
  );
  await started.promise;
  first.resolve({});
  second.resolve({ '9': active, '10': null });
  const settled = await results;
  assert.deepEqual(settled[8], { status: 'fulfilled', value: active });
  assert.deepEqual(settled[9], { status: 'fulfilled', value: null });
  assert.equal(settled.filter((r) => r.status === 'rejected').length, 14);
  assert.deepEqual(settled[16], { status: 'fulfilled', value: active });
  assert.equal(calls, 3);
});

test('two empty successful batches cannot discard a third batch of known titles', async () => {
  let calls = 0;
  let activeRequests = 0;
  let peak = 0;
  const queue = new CinemaBatch(async (ids) => {
    const n = ++calls;
    peak = Math.max(peak, ++activeRequests);
    await wait(5);
    activeRequests--;
    return n <= 2 ? {} : Object.fromEntries(ids.map((id) => [id, active]));
  });
  const settled = await Promise.allSettled(
    Array.from({ length: 24 }, (_, i) => queue.lookup(String(i + 1), signal()))
  );
  assert.equal(calls, 3);
  assert.equal(peak, 2);
  assert.equal(
    settled.slice(0, 16).filter((r) => r.status === 'rejected').length,
    16
  );
  assert.deepEqual(
    settled.slice(16),
    Array(8).fill({ status: 'fulfilled', value: active })
  );
});

test('negative answers are rechecked sooner than positive release evidence', () => {
  assert.equal(cinemaFreshFor(null), CINEMA_NEGATIVE_FRESH_MS);
  assert.equal(cinemaFreshFor(active), CINEMA_FRESH_MS);
  assert.equal(cinemaFreshFor(undefined), CINEMA_FRESH_MS);
});
