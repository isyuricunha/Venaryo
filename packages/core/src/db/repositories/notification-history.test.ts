import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import type { DbDriver } from '../driver/types.js';
import { initialiseConfig } from '../../config/index.js';
import { closeDb, initDb, getDb } from '../db.js';
import { NotificationHistoryRepository as history } from './notification-history.js';

describe('private notification history', () => {
  let dir: string;
  const now = Date.now();
  before(async () => {
    dir = await mkdtemp(join(tmpdir(), 'notification-history-'));
    const pg = process.env.VENARYO_HISTORY_TEST_PG;
    if (pg) {
      const u = new URL(pg);
      assert(['postgresql:', 'postgres:'].includes(u.protocol));
      assert.equal(u.hostname, 'localhost');
      assert.equal(u.pathname, '/venaryo_history_fixture');
      assert(
        /^\/tmp\/venaryo-notices-pg\.[a-z0-9]+\/sock$/i.test(
          u.searchParams.get('host') ?? ''
        )
      );
      assert([...u.searchParams.keys()].every((k) => k === 'host'));
    }
    await initDb(pg ?? 'sqlite://' + join(dir, 'history.sqlite'));
    await initialiseConfig();
  });
  after(async () => {
    await closeDb();
    await rm(dir, { recursive: true, force: true });
  });
  it('persists attempts and only recorded evidence, without storing identity or payload', async () => {
    const a = await history.record(
      { kind: 'catalog', channel: 'webhook', state: 'attempted', count: 7 },
      now
    );
    const b = await history.record(
      {
        kind: 'episode',
        channel: 'webhook',
        state: 'attempted',
        count: 1,
        attempt: 2,
      },
      now
    );
    assert(a && b && a !== b);
    await history.finish(a, { state: 'confirmed', httpStatus: 200 }, now + 1);
    await history.finish(
      b,
      { state: 'rate_limited', httpStatus: 429, retryAfterMs: 3000 },
      now + 2
    );
    await history.next(b, 'retry_scheduled', now + 3002);
    await history.finish(a, { state: 'ambiguous', httpStatus: 200 }, now + 3); // immutable outcome
    const page = await history.list(
      { days: 1, limit: 10, channel: 'webhook' },
      now + 4
    );
    const confirmed = page.items.find((r) => r.id === a)!;
    const retry = page.items.find((r) => r.id === b)!;
    assert.equal(confirmed.state, 'confirmed');
    assert.equal(confirmed.httpStatus, 200);
    assert.equal(confirmed.count, 7);
    assert.equal(retry.state, 'rate_limited');
    assert.equal(retry.attempt, 2);
    assert.equal(retry.retryAfterMs, 3000);
    assert.equal(retry.nextAt, now + 3002);
    assert.equal(retry.nextAction, 'retry_scheduled');
    assert(
      !Object.keys(retry).some((k) =>
        /user|url|destination|token|body|payload|title/i.test(k)
      )
    );
    assert.equal(page.counts.confirmed, 1);
    assert.equal(page.counts.rate_limited, 1);
  });
  it('uses stable keyset paging at equal timestamps, filters and retains the evidence count', async () => {
    const ids = await Promise.all(
      Array.from({ length: 5 }, () =>
        history.record(
          { kind: 'notice', channel: 'inbox', state: 'read', count: 1 },
          now + 5
        )
      )
    );
    const list = async (cursor?: { at: number; id: string }) =>
      history.list(
        {
          days: 1,
          limit: 2,
          kind: 'notice',
          channel: 'inbox',
          state: 'read',
          beforeAt: cursor?.at,
          beforeId: cursor?.id,
        },
        now + 6
      );
    const first = await list();
    assert(first.next);
    const second = await list(first.next);
    assert(second.next);
    const last = await list(second.next);
    assert.equal(last.next, null);
    const actual = [...first.items, ...second.items, ...last.items].map(
      (x) => x.id
    );
    assert.equal(new Set(actual).size, 5);
    assert.deepEqual([...actual].sort(), [...ids].sort());
    assert.equal(first.counts.read, 5);
    assert.equal(second.counts.read, 5); // aggregate independent of page
  });
  it('retains a scheduled publication window without inventing delivery', async () => {
    const id = await history.record(
      {
        kind: 'notice',
        channel: 'inbox',
        state: 'published',
        count: 1,
        availableAt: now + 60_000,
        expiresAt: now + 120_000,
      },
      now + 8
    );
    assert(id);
    const { items } = await history.list(
      { days: 1, limit: 10, kind: 'notice', state: 'published' },
      now + 9
    );
    assert.deepEqual(
      items.map((e) => [e.state, e.availableAt, e.expiresAt, e.httpStatus]),
      [['published', now + 60_000, now + 120_000, null]]
    );
  });
  it('prunes old/excess events but never touches viewer read or delivery tables', async () => {
    await history.record(
      { kind: 'notice', channel: 'inbox', state: 'published', count: 1 },
      now - 31 * 86400000
    );
    const old = await history.list({ days: 30, limit: 100 }, now + 7);
    assert(!old.items.some((r) => r.at === now - 31 * 86400000));
    const before = await getDb().count(
      'SELECT COUNT(*) FROM notification_history'
    );
    assert(before >= 8);
    const removed = await history.prune(now + 7, 3);
    assert(removed >= 5);
    assert.equal(
      await getDb().count('SELECT COUNT(*) FROM notification_history'),
      3
    );
    assert.equal(await getDb().count('SELECT COUNT(*) FROM episode_alerts'), 0);
    const remaining = await history.list({ days: 30, limit: 100 }, now + 7);
    assert.equal(remaining.items.length, 3);
    assert.equal(remaining.pending.total, 0);
  });
  // A second native SQLite handle holds the real file's writer lock. Before
  // scoping the busy timeout this made a 25ms timer wait about five seconds.
  it(
    'drops a locked SQLite history write without stalling the event loop or changing the normal timeout',
    { skip: !!process.env.VENARYO_HISTORY_TEST_PG, timeout: 12000 },
    async () => {
      const db = getDb();
      const busyTimeout = async (handle: DbDriver) =>
        Number(Object.values(await handle.one('PRAGMA busy_timeout'))[0]);
      const original = await busyTimeout(db);
      assert.equal(original, 5000);
      const external = new Database(join(dir, 'history.sqlite'), {
        fileMustExist: true,
      });
      try {
        external.exec('BEGIN IMMEDIATE');
        const began = performance.now();
        const tick = new Promise<number>((resolve) =>
          setTimeout(() => resolve(performance.now() - began), 25)
        );
        const id = await history.record({
          kind: 'catalog',
          channel: 'webhook',
          state: 'attempted',
          count: 1,
        });
        const elapsed = performance.now() - began;
        const callback = await tick;
        assert.equal(id, undefined);
        // Broad enough for a busy CI host, but a 5-second synchronous busy
        // timeout cannot pass either assertion.
        assert(elapsed < 500, 'history insert stalled ' + elapsed + 'ms');
        assert(callback < 500, '25ms callback stalled ' + callback + 'ms');
        assert.equal(await busyTimeout(db), original);
        console.log(
          'SQLite external writer lock: attempt=' +
            elapsed.toFixed(1) +
            'ms, 25ms callback=' +
            callback.toFixed(1) +
            'ms, busy_timeout restored=' +
            original
        );
      } finally {
        if (external.inTransaction) external.exec('ROLLBACK');
        external.close();
      }
      // The next successful history write must commit, and regular
      // transactions still use their normal wait policy.
      assert(
        await history.record({
          kind: 'catalog',
          channel: 'webhook',
          state: 'attempted',
          count: 1,
        })
      );
      assert.equal(await db.tx(busyTimeout), original);
    }
  );
  it(
    'serializes scoped SQLite timeout changes with ordinary queries and restores a non-default prior value after rollback',
    { skip: !!process.env.VENARYO_HISTORY_TEST_PG, timeout: 12000 },
    async () => {
      const db = getDb();
      const busyTimeout = async (handle: DbDriver) =>
        Number(Object.values(await handle.one('PRAGMA busy_timeout'))[0]);
      const original = await busyTimeout(db);
      const entered = Promise.withResolvers<void>(),
        release = Promise.withResolvers<void>();
      try {
        await db.query('PRAGMA busy_timeout = 1234');
        const scoped = db.tx(
          async (tx) => {
            entered.resolve();
            assert.equal(await busyTimeout(tx), 0);
            await release.promise;
            throw Error('fixture rollback');
          },
          { sqliteBusyTimeout: 'fail-fast' }
        );
        const rejected = assert.rejects(scoped, /fixture rollback/);
        await entered.promise;
        let ordinaryCompleted = false;
        const ordinary = busyTimeout(db).then((value) => {
          ordinaryCompleted = true;
          return value;
        });
        await new Promise((resolve) => setTimeout(resolve, 25));
        assert.equal(
          ordinaryCompleted,
          false,
          'ordinary query bypassed the scoped transaction mutex'
        );
        release.resolve();
        await rejected;
        assert.equal(await ordinary, 1234);
        assert.equal(await db.tx(busyTimeout), 1234);
      } finally {
        release.resolve();
        await db.query('PRAGMA busy_timeout = ' + original);
      }
      assert.equal(await busyTimeout(db), original);
    }
  );
});
