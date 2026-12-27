import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initialiseConfig } from '../../config/index.js';
import { closeDb, getDb, initDb } from '../db.js';
import { runMigrations } from '../migrations/runner.js';
import {
  noticeInputSchema,
  noticeProviders,
  type NoticeInput,
} from './notice-contract.js';
import { NoticeRepository as repo, NoticeError } from './notices.js';

const a = { uuid: 'test-owner-a', profile: '' },
  b = { uuid: 'test-owner-a', profile: 'test-child' },
  c = { uuid: 'test-owner-b', profile: '' };
const input: NoticeInput = {
  title: 'Aviso de catálogo',
  body: 'Uma das fontes está errada.\nAs outras funcionam.',
  severity: 'warning',
  banner: false,
  target: null,
  startsAt: null,
  expiresAt: null,
};
const page = { limit: 20, offset: 0 };
const seed = (v: Partial<NoticeInput> = {}) =>
  repo.create({ ...input, ...v }, 'test-admin');
async function publish(v: Partial<NoticeInput> = {}) {
  const draft = await seed(v);
  return repo.status(draft.id, 'published', 'test-admin', draft.updatedAt);
}
const is = (status: number) => (err: unknown) =>
  err instanceof NoticeError && err.status === status;
let dir: string;
describe('instance notices, profile receipts and exact title scope', () => {
  before(async () => {
    dir = await mkdtemp(join(tmpdir(), 'venaryo-notices-'));
    // PG verification uses an explicitly provisioned, disposable DB. Never
    // fall back to DATABASE_URI or a developer's application database.
    const pg = process.env.VENARYO_NOTICES_TEST_PG;
    if (pg) {
      const dest = new URL(pg);
      // Only a dedicated local Unix socket is allowed: this fixture deletes its own notices.
      if (
        !['postgres:', 'postgresql:'].includes(dest.protocol) ||
        dest.hostname !== 'localhost' ||
        dest.pathname !== '/venaryo_notices_fixture' ||
        [...dest.searchParams.keys()].some((k) => k !== 'host') ||
        !/^\/tmp\/venaryo-notices-pg\.[a-z0-9]+\/sock$/i.test(
          dest.searchParams.get('host') ?? ''
        )
      )
        throw Error(
          'Use a disposable local venaryo_notices_fixture database and test socket'
        );
    }
    const uri = pg ?? 'sqlite://' + join(dir, 'notices.sqlite');
    const db = await initDb(uri);
    await initialiseConfig();
    await runMigrations(db); // harmless repeat with populated schema metadata
    for (const uuid of [a.uuid, c.uuid])
      await db.exec(
        'INSERT INTO users(uuid,password_hash,config,config_salt) VALUES (?,?,?,?)',
        [uuid, 'fixture', '{}', 'unused']
      );
  });
  after(async () => {
    await closeDb();
    if (dir) await rm(dir, { recursive: true, force: true });
  });
  beforeEach(async () => {
    await getDb().exec('DELETE FROM venaryo_notices');
  });
  it('delivers only opted-in, live, unread global notices independently of banners', async () => {
    const now = Date.now();
    await publish({ banner: true });
    await seed({ notifyDevice: true });
    const n = await publish({
      notifyDevice: true,
      startsAt: now + 60000,
      expiresAt: now + 120000,
    });
    assert.equal((await repo.device(a, now)).items.length, 0);
    assert.equal((await repo.device(a, now + 60000)).items[0].id, n.id);
    assert.equal((await repo.device(a, now + 120000)).items.length, 0);
    const active = await publish({ notifyDevice: true });
    await repo.mark(a, active.id, active.revision);
    assert.equal((await repo.device(a)).items.length, 0);
    assert.equal((await repo.device(b)).items[0].id, active.id);
    const edited = await repo.edit(
      active.id,
      { ...input, notifyDevice: true, banner: true },
      'admin',
      active.updatedAt
    );
    assert.equal((await repo.device(a)).items[0].revision, edited.revision);
    await repo.status(active.id, 'withdrawn', 'admin', edited.updatedAt);
    assert.equal((await repo.device(a)).items.length, 0);
    assert.equal(
      noticeInputSchema.safeParse({
        ...input,
        notifyDevice: true,
        target: {
          kind: 'series',
          provider: 'imdb',
          id: 'tt13918446',
          label: 'Series',
        },
      }).success,
      false
    );
  });
  it('returns the newest device notifications across both global and personal feeds', async () => {
    for (let i = 0; i < 50; i++) await publish({ notifyDevice: true });
    const now = Date.now() + 100;
    const ttl = 30 * 86_400_000;
    const fixtures = (
      [
        [a, 'mine', 10, 0],
        [b, 'other-profile', 9, 0],
        [c, 'other-account', 8, 0],
        [a, 'expired', ttl, 0],
        [a, 'already-read', 7, 1],
      ] as const
    ).map(([owner, title, age, seen]) => ({
      owner,
      title,
      age,
      seen,
      id: randomUUID(),
    }));
    const db = getDb();
    try {
      for (const { owner, title, age, seen, id } of fixtures) {
        await db.exec(
          'INSERT INTO viewer_interests(uuid,profile,item,followed,changed) VALUES (?,?,?,?,?)',
          [owner.uuid, owner.profile, id, 1, 1]
        );
        await db.exec(
          'INSERT INTO episode_alerts(uuid,profile,item,episode,id,title,body,created,seen) VALUES (?,?,?,?,?,?,?,?,?)',
          [
            owner.uuid,
            owner.profile,
            id,
            id,
            id,
            title,
            'fixture',
            now - age,
            seen,
          ]
        );
      }
      const { items } = await repo.device(a, now);
      assert.equal(items.length, 50);
      assert.deepEqual(items[0], {
        id: fixtures[0].id,
        title: 'mine',
        body: 'fixture',
        revision: 1,
        expiresAt: now - 10 + ttl,
      });
      const forbidden = new Set<string>(fixtures.slice(1).map(({ id }) => id));
      assert.equal(
        items.some(({ id }) => forbidden.has(id)),
        false
      );
      assert.equal((await repo.device(b, now)).items[0].id, fixtures[1].id);
      assert.equal((await repo.device(c, now)).items[0].id, fixtures[2].id);
      const inbox = await repo.inbox(a, { limit: 7, offset: 49 }, now);
      assert.equal(inbox.total, 50);
      assert.equal(inbox.unreadCount, 50);
      assert.equal(inbox.items.length, 1);
    } finally {
      for (const { owner, id } of fixtures)
        await db.exec(
          'DELETE FROM viewer_interests WHERE uuid=? AND profile=? AND item=?',
          [owner.uuid, owner.profile, id]
        );
    }
  });
  it('does not fan out on publish; offline viewers and later accounts see the same active inbox', async () => {
    await seed({ title: 'Draft' });
    const n = await publish({ banner: true });
    assert.equal(
      await getDb().count('SELECT COUNT(*) FROM venaryo_notice_reads'),
      0
    );
    const late = { uuid: 'notice-late-fixture', profile: '' };
    await getDb().exec(
      'INSERT INTO users(uuid,password_hash,config,config_salt) VALUES (?,?,?,?)',
      [late.uuid, 'test', '{}', 'unused']
    );
    for (const o of [a, b, c, late]) {
      const inbox = await repo.inbox(o, page);
      assert.equal(inbox.total, 1);
      assert.equal(inbox.unreadCount, 1);
      assert.equal(inbox.banner?.id, n.id);
      assert.equal('status' in inbox.items[0], false);
      assert.equal('created_by' in inbox.items[0], false);
    }
  });
  it('scopes idempotent receipts to the authenticated account+profile, not shared watch history', async () => {
    const n = await publish({ banner: true });
    await Promise.all([
      repo.mark(a, n.id, n.revision),
      repo.mark(a, n.id, n.revision),
    ]);
    assert.equal(
      await getDb().count('SELECT COUNT(*) FROM venaryo_notice_reads'),
      1
    );
    assert.equal((await repo.inbox(a, page)).banner, null);
    assert.equal((await repo.inbox(a, page)).items[0].read, true);
    assert.equal((await repo.inbox(b, page)).unreadCount, 1);
    assert.equal((await repo.inbox(c, page)).unreadCount, 1);
  });
  it('handles UTC start-inclusive/end-exclusive, withdraw, expiration and idempotent publication', async () => {
    const now = Date.now(),
      startsAt = now + 50000,
      expiresAt = now + 70000;
    const n = await publish({ startsAt, expiresAt, banner: true });
    assert.equal((await repo.inbox(a, page, startsAt - 1)).total, 0);
    assert.equal((await repo.inbox(a, page, startsAt)).items[0].id, n.id);
    assert.equal((await repo.inbox(a, page, expiresAt)).total, 0);
    await assert.rejects(repo.mark(a, n.id, n.revision, startsAt - 1), is(404));
    assert.equal(
      (await repo.status(n.id, 'published', 'test-admin', n.updatedAt))
        .revision,
      n.revision
    );
    const w = await repo.status(n.id, 'withdrawn', 'test-admin', n.updatedAt);
    assert.equal((await repo.inbox(a, page, startsAt)).total, 0);
    assert.equal(
      (await repo.status(n.id, 'withdrawn', 'test-admin', w.updatedAt))
        .revision,
      w.revision
    );
    assert.equal(
      (await repo.status(n.id, 'published', 'test-admin', w.updatedAt))
        .revision,
      w.revision + 1
    );
    const expired = await seed({ expiresAt: now - 1000 });
    await assert.rejects(
      repo.status(expired.id, 'published', 'test-admin', expired.updatedAt),
      is(422)
    );
  });
  it('never leaks a scoped notice through global inbox/banner; exact provider, type and ID govern matches, not its label', async () => {
    for (const provider of noticeProviders) {
      const id = provider === 'imdb' ? 'tt1234567' : '1234567';
      const t = await publish({
        target: { kind: 'series', provider, id, label: 'Harry Potter' },
      });
      assert.equal(
        (await repo.title(a, { kind: 'movie', provider, id }, page)).total,
        0
      );
      assert.deepEqual(
        (await repo.title(a, { kind: 'series', provider, id }, page)).items.map(
          (n) => n.id
        ),
        [t.id]
      );
      assert.equal(
        (await repo.title(a, { kind: 'series', provider, id: id + '2' }, page))
          .total,
        0
      );
      await repo.mark(a, t.id, t.revision);
      assert.equal(
        (await repo.title(a, { kind: 'series', provider, id }, page)).items[0]
          .read,
        true
      );
      await repo.remove(t.id, t.updatedAt);
    }
    const n = await publish({
      target: {
        kind: 'movie',
        provider: 'tmdb',
        id: '99',
        label: 'Doppelgänger',
      },
    });
    assert.equal((await repo.inbox(a, page)).total, 0);
    assert.equal((await repo.inbox(a, page)).banner, null);
    assert.equal(
      (await repo.title(a, { kind: 'movie', provider: 'tvdb', id: '99' }, page))
        .total,
      0
    );
    const unrelated = await publish({
      target: {
        kind: 'movie',
        provider: 'imdb',
        id: 'tt1234567',
        label: 'Doppelgänger',
      },
    });
    assert.deepEqual(
      (
        await repo.title(a, { kind: 'movie', provider: 'tmdb', id: '99' }, page)
      ).items.map((n) => n.id),
      [n.id]
    );
    assert.deepEqual(
      (
        await repo.title(
          a,
          { kind: 'movie', provider: 'imdb', id: 'tt1234567' },
          page
        )
      ).items.map((n) => n.id),
      [unrelated.id]
    );
  });
  it('counts unread and finds an opted-in banner independently of the current page; read-all marks only visible global revisions', async () => {
    const banner = await publish({ banner: true });
    await publish();
    await publish();
    const target = await publish({
      target: { kind: 'series', provider: 'kitsu', id: '88', label: 'Anime' },
    });
    await seed({ banner: true });
    const future = Date.now() + 20000;
    await publish({ startsAt: future, banner: true });
    const inbox = await repo.inbox(b, { limit: 1, offset: 3 });
    assert.equal(inbox.items.length, 0);
    assert.equal(inbox.unreadCount, 3);
    assert.equal(inbox.banner?.id, banner.id);
    await repo.markAll(b);
    await repo.markAll(b);
    assert.equal((await repo.inbox(b, page)).unreadCount, 0);
    assert.equal((await repo.inbox(b, page, future)).unreadCount, 1);
    assert.equal((await repo.inbox(a, page)).unreadCount, 3);
    assert.equal(
      (
        await repo.title(
          b,
          { kind: 'series', provider: 'kitsu', id: '88' },
          page
        )
      ).items[0].read,
      false
    );
    await assert.rejects(repo.mark(a, target.id, target.revision + 1), is(409));
  });
  it('marks global and personal alerts atomically at one cutoff', async () => {
    const db = getDb();
    const global = await publish({ notifyDevice: true });
    const target = { kind: 'series', provider: 'tmdb', id: '900' } as const;
    await publish({ target: { ...target, label: 'Other fixture' } });
    const cutoff = Date.now() + 100;
    const ttl = 30 * 86_400_000;
    const entries = (
      [
        [a, 'old', cutoff - 1],
        [a, 'boundary', cutoff],
        [a, 'expired', cutoff - ttl],
        [b, 'other-profile', cutoff - 1],
        [c, 'other-account', cutoff - 1],
      ] as const
    ).map(([owner, title, created]) => ({
      owner,
      title,
      created,
      id: randomUUID(),
    }));
    const late = randomUUID();
    // The INSERT trigger uses a synthetic clock, including an alert inserted after the cutoff.
    const insertLate = `INSERT INTO episode_alerts(uuid,profile,item,episode,id,title,body,created)
      VALUES ('test-owner-a','','${late}','${late}','${late}','late','fixture',${cutoff + 1})`;
    const pg = db.dialect === 'postgres';
    const countUnread = () =>
      db.count(
        'SELECT COUNT(*) FROM episode_alerts WHERE uuid=? AND profile=? AND seen=0',
        [a.uuid, a.profile]
      );
    const dropFault = async () => {
      await db.exec(
        `DROP TRIGGER IF EXISTS mark_all_fault${pg ? ' ON episode_alerts' : ''}`
      );
      if (pg) await db.exec('DROP FUNCTION IF EXISTS mark_all_fault()');
    };
    const dropLate = async () => {
      await db.exec(
        `DROP TRIGGER IF EXISTS mark_all_late${pg ? ' ON venaryo_notice_reads' : ''}`
      );
      if (pg) await db.exec('DROP FUNCTION IF EXISTS mark_all_late()');
    };
    try {
      for (const { owner, title, created, id } of entries) {
        await db.exec(
          'INSERT INTO viewer_interests(uuid,profile,item,followed,changed) VALUES (?,?,?,?,?)',
          [owner.uuid, owner.profile, id, 1, 1]
        );
        await db.exec(
          'INSERT INTO episode_alerts(uuid,profile,item,episode,id,title,body,created) VALUES (?,?,?,?,?,?,?,?)',
          [owner.uuid, owner.profile, id, id, id, title, 'fixture', created]
        );
      }
      await db.exec(
        'INSERT INTO viewer_interests(uuid,profile,item,followed,changed) VALUES (?,?,?,?,?)',
        [a.uuid, a.profile, late, 1, 1]
      );
      if (pg) {
        await db.exec(
          "CREATE FUNCTION mark_all_fault() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'receipt failure fixture'; END $$"
        );
        await db.exec(
          'CREATE TRIGGER mark_all_fault BEFORE UPDATE OF seen ON episode_alerts FOR EACH ROW EXECUTE FUNCTION mark_all_fault()'
        );
      } else {
        await db.exec(
          "CREATE TRIGGER mark_all_fault BEFORE UPDATE OF seen ON episode_alerts BEGIN SELECT RAISE(ABORT,'receipt failure fixture'); END"
        );
      }
      // A database failure in the second write must not commit the first.
      await assert.rejects(repo.markAll(a, cutoff), /receipt failure fixture/);
      assert.equal((await repo.inbox(a, page, cutoff)).unreadCount, 1);
      assert.equal(await countUnread(), 3);
      await dropFault();
      if (pg) {
        await db.exec(
          `CREATE FUNCTION mark_all_late() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN ${insertLate}; RETURN NEW; END $$`
        );
        await db.exec(
          'CREATE TRIGGER mark_all_late AFTER INSERT ON venaryo_notice_reads FOR EACH ROW EXECUTE FUNCTION mark_all_late()'
        );
      } else {
        await db.exec(
          `CREATE TRIGGER mark_all_late AFTER INSERT ON venaryo_notice_reads BEGIN ${insertLate}; END`
        );
      }
      // One transaction, with the same active-window cutoff for both writes.
      await repo.markAll(a, cutoff);
      assert.equal((await repo.inbox(a, page, cutoff)).unreadCount, 0);
      assert.equal((await repo.title(a, target, page)).items[0].read, false);
      assert.equal((await repo.inbox(b, page, cutoff)).items[0].id, global.id);
      assert.equal((await repo.inbox(b, page, cutoff)).unreadCount, 1);
      assert.equal((await repo.inbox(c, page, cutoff)).unreadCount, 1);
      assert.equal(await countUnread(), 2);
      const actual = await db.query<{ id: string; seen: number }>(
        'SELECT id,seen FROM episode_alerts'
      );
      const byId = new Map(actual.map(({ id, seen }) => [id, Number(seen)]));
      for (const e of entries)
        assert.equal(
          byId.get(e.id),
          Number(e.owner === a && e.title !== 'expired')
        );
      assert.equal(byId.get(late), 0);
      await dropLate();
      await repo.markAll(a, cutoff);
      assert.equal(await countUnread(), 2);
      await repo.markAll(a, cutoff + 1);
      assert.equal(await countUnread(), 1);
    } finally {
      await dropFault();
      await dropLate();
      for (const { owner, id } of [...entries, { owner: a, id: late }]) {
        await db.exec(
          'DELETE FROM viewer_interests WHERE uuid=? AND profile=? AND item=?',
          [owner.uuid, owner.profile, id]
        );
      }
    }
  });
  // SQLite already holds its mutex around the whole transaction.
  if (process.env.VENARYO_NOTICES_TEST_PG)
    it('keeps concurrent PostgreSQL mark-all requests idempotent without absorbing later alerts', async () => {
      const db = getDb();
      assert.equal(db.dialect, 'postgres');
      const existing = randomUUID(),
        late = randomUUID();
      const boundary = Date.now() + 100;
      const insertAlert = async (id: string) => {
        await db.exec(
          'INSERT INTO episode_alerts(uuid,profile,item,episode,id,title,body,created) VALUES (?,?,?,?,?,?,?,?)',
          [
            a.uuid,
            a.profile,
            id,
            id,
            id,
            'concurrent fixture',
            'body',
            boundary - 1,
          ]
        );
      };
      const state = async (id: string) =>
        Number(
          (
            await db.one<{ seen: number }>(
              'SELECT seen FROM episode_alerts WHERE id=?',
              [id]
            )
          ).seen
        );
      // Hold a target row until both callers are really executing and blocked.
      // A separate pool checkout commits any intervening episode, without sleeps.
      async function both(
        lock: string,
        args: unknown[],
        cutoff: number,
        afterBlocked?: () => Promise<void>
      ) {
        let settled: Promise<PromiseSettledResult<void>[]> | undefined;
        try {
          await db.tx(async (control) => {
            await control.query(lock, args);
            settled = Promise.allSettled([
              repo.markAll(a, cutoff),
              repo.markAll(a, cutoff),
            ]);
            let blocked = 0;
            const deadline = Date.now() + 6000;
            do {
              await control.exec('SELECT pg_stat_clear_snapshot()');
              blocked = await control.count(
                "SELECT COUNT(*) FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() AND wait_event_type='Lock' AND (query LIKE '%UPDATE episode_alerts%' OR query LIKE '%INSERT INTO venaryo_notice_reads%')"
              );
              if (blocked >= 2) break;
              await new Promise((resolve) => setTimeout(resolve, 20));
            } while (Date.now() < deadline);
            assert.equal(
              blocked,
              2,
              'both mark-all transactions must actually be blocked'
            );
            await afterBlocked?.();
          });
          const result = await settled!;
          assert.deepEqual(
            result.map((r) => r.status),
            ['fulfilled', 'fulfilled'],
            JSON.stringify(result)
          );
        } finally {
          await settled;
        }
      }
      try {
        for (const id of [existing, late])
          await db.exec(
            'INSERT INTO viewer_interests(uuid,profile,item,followed,changed) VALUES (?,?,?,?,?)',
            [a.uuid, a.profile, id, 1, 1]
          );
        await insertAlert(existing);
        await both(
          'SELECT id FROM episode_alerts WHERE id=? FOR UPDATE',
          [existing],
          boundary,
          () => insertAlert(late)
        );
        assert.equal(await state(existing), 1);
        assert.equal(await state(late), 0);
        await repo.markAll(a, boundary);
        assert.equal(await state(late), 1);
        const initial = await publish();
        await both(
          'SELECT id FROM venaryo_notices WHERE id=? FOR UPDATE',
          [initial.id],
          Date.now() + 100
        );
        assert.equal((await repo.inbox(a, page)).unreadCount, 0);
        await repo.mark(a, initial.id, initial.revision);
        await repo.edit(
          initial.id,
          { ...input, title: 'Updated concurrent global' },
          'test-admin',
          initial.updatedAt
        );
        await both(
          'SELECT notice_id FROM venaryo_notice_reads WHERE notice_id=? AND account_uuid=? AND profile_id=? FOR UPDATE',
          [initial.id, a.uuid, a.profile],
          Date.now() + 100
        );
        assert.equal((await repo.inbox(a, page)).unreadCount, 0);
        assert.equal((await repo.inbox(b, page)).unreadCount, 1);
        assert.equal((await repo.inbox(c, page)).unreadCount, 1);
      } finally {
        for (const id of [existing, late])
          await db.exec(
            'DELETE FROM viewer_interests WHERE uuid=? AND profile=? AND item=?',
            [a.uuid, a.profile, id]
          );
      }
    });
  it('reports the next unread-count change across all pages, excluding read, out-of-scope and already-ended notices', async () => {
    const now = Date.now(),
      expire = now + 60000,
      begin = now + 90000;
    const expiry = await publish({ expiresAt: expire });
    const read = await publish({ expiresAt: now + 10000 });
    await repo.mark(a, read.id, read.revision);
    await publish({
      target: { kind: 'movie', provider: 'tmdb', id: '84', label: 'Off-scope' },
      expiresAt: now + 5000,
    });
    await publish({ startsAt: begin });
    const emptyPage = { offset: 20, limit: 1 };
    const initial = await repo.inbox(a, emptyPage, now);
    assert.deepEqual(initial.items, []);
    assert.equal(initial.countValidUntil, expire);
    assert.equal(initial.unreadCount, 1);
    const after = await repo.inbox(a, emptyPage, expire);
    assert.equal(after.countValidUntil, begin);
    assert.equal(after.unreadCount, 0);
    const started = await repo.inbox(a, emptyPage, begin);
    assert.equal(started.unreadCount, 1);
    assert.equal(started.countValidUntil, null);
    const bView = await repo.inbox(b, emptyPage, now);
    assert.equal(bView.countValidUntil, read.expiresAt);
    await repo.mark(a, expiry.id, expiry.revision, now);
    assert.equal((await repo.inbox(a, emptyPage, now)).countValidUntil, begin);
  });
  it('material edits re-arm unread with optimistic concurrency; stale receipts never accept unseen text', async () => {
    const n = await publish({ banner: true });
    await repo.mark(a, n.id, n.revision);
    const original = { ...input, banner: true };
    assert.equal(
      (await repo.edit(n.id, original, 'test-admin', n.updatedAt)).revision,
      n.revision
    );
    assert.equal((await repo.inbox(a, page)).unreadCount, 0);
    const updated = await repo.edit(
      n.id,
      { ...original, body: 'A fonte foi corrigida.' },
      'test-admin',
      n.updatedAt
    );
    assert.equal(updated.revision, n.revision + 1);
    assert.ok(updated.updatedAt > n.updatedAt);
    await assert.rejects(
      repo.edit(n.id, original, 'test-admin', n.updatedAt),
      is(409)
    );
    await assert.rejects(repo.mark(a, n.id, n.revision), is(409));
    assert.equal((await repo.inbox(a, page)).unreadCount, 1);
    await repo.mark(a, n.id, updated.revision);
    const withdrawn = await repo.status(
      n.id,
      'withdrawn',
      'test-admin',
      updated.updatedAt
    );
    assert.equal((await repo.inbox(a, page)).total, 0);
    const republished = await repo.status(
      n.id,
      'published',
      'test-admin',
      withdrawn.updatedAt
    );
    assert.equal((await repo.inbox(a, page)).unreadCount, 1);
    const draft = await seed();
    await assert.rejects(repo.mark(b, draft.id, draft.revision), is(404));
    await repo.remove(n.id, republished.updatedAt);
    assert.equal(
      await getDb().count('SELECT COUNT(*) FROM venaryo_notice_reads'),
      0
    );
  });
  it('does not publish, withdraw, or delete a notice changed after the administrator reviewed it', async () => {
    const detail = {
      kind: 'series' as const,
      provider: 'tmdb' as const,
      id: '42',
      label: 'Catalog example',
    };
    const draft = await seed({ target: detail });
    // A second operator broadens the draft to everyone while A is deciding.
    const global = await repo.edit(
      draft.id,
      { ...input, banner: true },
      'admin-b',
      draft.updatedAt
    );
    await assert.rejects(
      repo.status(draft.id, 'published', 'admin-a', draft.updatedAt),
      is(409)
    );
    await assert.rejects(repo.remove(draft.id, draft.updatedAt), is(409));
    assert.equal((await repo.inbox(a, page)).total, 0);
    const live = await repo.status(
      global.id,
      'published',
      'admin-b',
      global.updatedAt
    );
    const revised = await repo.edit(
      live.id,
      { ...input, banner: true, title: 'Updated by B' },
      'admin-b',
      live.updatedAt
    );
    await assert.rejects(
      repo.status(live.id, 'withdrawn', 'admin-a', live.updatedAt),
      is(409)
    );
    await assert.rejects(
      repo.status(live.id, 'published', 'admin-a', live.updatedAt),
      is(409)
    );
    await assert.rejects(repo.remove(live.id, live.updatedAt), is(409));
    assert.equal((await repo.inbox(a, page)).items[0].title, 'Updated by B');
    // Competing confirmed ops cannot both consume the exact same version.
    const race = await Promise.allSettled([
      repo.status(live.id, 'withdrawn', 'admin-a', revised.updatedAt),
      repo.edit(
        live.id,
        { ...input, body: 'Edited during withdrawal' },
        'admin-b',
        revised.updatedAt
      ),
    ]);
    assert.equal(race.filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal(
      race.filter((r) => r.status === 'rejected' && is(409)(r.reason)).length,
      1
    );
  });
  it('rejects unknown fields, names in place of IDs, bidi controls, title banners and bad windows; body stays plain text', () => {
    for (const extra of [
      { admin: true },
      { title: '  ' },
      { title: 'x'.repeat(121) },
      { body: 'x'.repeat(2001) },
      { body: 'bad\u202eheading' },
      { startsAt: 3, expiresAt: 2 },
      {
        target: {
          kind: 'series',
          provider: 'tmdb',
          id: 'Harry Potter',
          label: 'Harry Potter',
        },
      },
      {
        target: { kind: 'series', provider: 'tmdb', id: '1', label: 'TV' },
        banner: true,
      },
    ]) {
      assert.equal(
        noticeInputSchema.safeParse({ ...input, ...extra }).success,
        false
      );
    }
    assert.equal(
      noticeInputSchema.parse({
        ...input,
        body: '  <b>Não é HTML</b>\r\nNota  ',
      }).body,
      '<b>Não é HTML</b>\nNota'
    );
  });
});
