import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, it } from 'node:test';
import { initialiseConfig } from '../../config/index.js';
import { closeDb, getDb, initDb } from '../db.js';
import { sql } from '../sql.js';
import { DirectMediaSessionRepository as sessions } from './direct-media-sessions.js';
import { UserRepository } from './users.js';

let directory: string;
let dbUrl: string;
let uuid: string;
const day = 86_400_000;

before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'venaryo-media-session-test-'));
  const pg = process.env.TEST_VIEWER_SESSIONS_DATABASE_URI;
  if (pg) {
    const url = new URL(pg);
    assert.equal(url.protocol, 'postgresql:');
    assert.equal(url.hostname, '127.0.0.1');
    assert.equal(url.pathname, '/venaryo_sessions_test');
    assert.equal(url.username, 'venaryo_fixture');
  }
  dbUrl = pg ?? 'sqlite://' + join(directory, 'fixture.sqlite');
  await initDb(dbUrl);
  await initialiseConfig();
  ({ uuid } = await UserRepository.createUser(
    {
      presets: [],
      checkOwned: true,
      formatter: { id: 'gdrive' },
      sortCriteria: { global: [] },
    },
    'local disposable fixture'
  ));
});
after(async () => {
  await closeDb();
  if (directory) await rm(directory, { recursive: true, force: true });
});

it('logout is persistent and isolated to a single sign-in', async () => {
  const now = Date.now();
  const first = await sessions.create(uuid, now);
  const other = await sessions.create(uuid, now);
  assert.notEqual(first, other);
  assert(await sessions.renew(first, now));
  await sessions.revoke(first);
  await sessions.revoke(first);
  await closeDb();
  await initDb(dbUrl);
  assert(!(await sessions.isActive(first, now)));
  assert(!(await sessions.renew(first, now)));
  assert(await sessions.isActive(other, now));
  assert(!(await sessions.isActive(undefined, now)));
  assert(!(await sessions.isActive('not-a-session', now)));
});

it('only live records are renewable, expired rows are reclaimed at sign-in', async () => {
  const now = Date.now();
  const expired = await sessions.create(uuid, now);
  const active = await sessions.create(uuid, now);
  assert(await sessions.renew(active, now + 89 * day));
  assert(!(await sessions.renew(expired, now + 90 * day)));
  assert(!(await sessions.isActive(expired, now + 90 * day)));
  assert(await sessions.isActive(active, now + 91 * day));
  await sessions.create(uuid, now + 91 * day);
  assert.equal(
    await getDb().count(
      sql`SELECT COUNT(*) FROM direct_media_sessions WHERE id = ${expired}`
    ),
    0
  );
  assert(await sessions.isActive(active, now + 91 * day));
});

it('tracks device metadata, viewer boundaries and selective persistent revocation', async () => {
  const fixture = {
    presets: [],
    checkOwned: true,
    formatter: { id: 'gdrive' as const },
    sortCriteria: { global: [] },
  };
  const account = (
    await UserRepository.createUser(fixture, 'device fixture first')
  ).uuid;
  const foreign = (
    await UserRepository.createUser(fixture, 'device fixture second')
  ).uuid;
  const now = Date.now();
  const device = (profileId: string, name: string) => ({
    profileId,
    device: name,
    client: 'Fixture',
    version: '1.0',
  });
  const a = await sessions.create(account, now, device('a', 'Phone'));
  const b = await sessions.create(account, now, device('a', 'Desktop'));
  const c = await sessions.create(account, now, device('b', 'TV'));
  const d = await sessions.create(foreign, now, device('a', 'Other account'));
  const legacy = await sessions.create(account, now);
  assert(
    await sessions.touch(legacy, account, device('b', 'Old device'), now + 1)
  );
  assert(
    await sessions.touch(a, account, device('b', 'Switched'), now + 20 * 60_000)
  );
  assert(!(await sessions.touch(a, foreign, device('a', 'Foreign'), now)));
  assert(await sessions.activeFor(a, account, now));
  assert(!(await sessions.activeFor(a, foreign, now)));
  // Simulate a last-used device that has now expired, but its row has not
  // been reclaimed yet. Neither listing nor revocation includes this row.
  const expired = await sessions.create(
    account,
    now - 90 * day - 1,
    device('a', 'Expired device')
  );
  assert(!(await sessions.activeFor(expired, account, now)));
  assert.equal(
    await sessions.revokeForViewer(account, null, a, expired),
    false
  );
  const owned = await sessions.listForViewer(account, null, a, 0, 50, now);
  assert.equal(owned.total, 4);
  assert.equal(owned.sessions[0].id, a);
  assert.equal(owned.sessions[0].current, true);
  assert.equal(owned.sessions[0].device, 'Phone');
  assert.equal(owned.sessions[0].lastUsedAt, now + 20 * 60_000);
  assert.equal(
    owned.sessions.some((s) => s.id === d),
    false
  );
  const profile = await sessions.listForViewer(account, 'a', a, 0, 50, now);
  assert.deepEqual(profile.sessions.map((s) => s.id).sort(), [a, b].sort());
  assert.equal(await sessions.revokeForViewer(account, 'a', a, a), false);
  assert.equal(await sessions.revokeForViewer(account, 'a', a, c), false);
  assert.equal(await sessions.revokeForViewer(account, null, a, d), false);
  assert(await sessions.revokeForViewer(account, 'a', a, b));
  assert(!(await sessions.activeFor(b, account, now)));
  assert(!(await sessions.touch(b, account, device('a', 'Replay'), now)));
  assert.equal(await sessions.revokeOthers(account, null, a), 2);
  assert.equal(
    await getDb().count(
      sql`SELECT COUNT(*) FROM direct_media_sessions WHERE id = ${expired}`
    ),
    1
  );
  assert.equal(
    (await sessions.listForViewer(account, null, a, 0, 50, now)).total,
    1
  );
  assert(await sessions.activeFor(a, account, now));
  assert(await sessions.activeFor(d, foreign, now));
  assert(!(await sessions.activeFor(c, account, now)));
  assert(!(await sessions.activeFor(legacy, account, now)));
  await closeDb();
  await initDb(dbUrl);
  assert(!(await sessions.renew(b, now)));
  assert(await sessions.activeFor(a, account, now));

  const e = await sessions.create(
    account,
    now,
    device('a', 'Concurrent phone')
  );
  const results = await Promise.all([
    sessions.revokeOthers(account, null, a),
    sessions.revokeOthers(account, null, e),
  ]);
  assert.equal(
    results.reduce((sum, count) => sum + count, 0),
    1
  );
  assert.notEqual(
    await sessions.activeFor(a, account, now),
    await sessions.activeFor(e, account, now)
  );
});
