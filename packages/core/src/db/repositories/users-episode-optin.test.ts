import assert from 'node:assert/strict';
import { after, before, it } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initialiseConfig, settingsStore } from '../../config/index.js';
import { closeDb, getDb, initDb } from '../db.js';
import { UserRepository } from './users.js';

const password = 'disposable profile test';
let dir: string;
before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'venaryo-profile-optin-'));
  const socket = process.env.VENARYO_EPISODE_OPTIN_PG_SOCKET;
  if (
    socket &&
    !/^\/tmp\/venaryo-episode-optin-pg\.[a-z0-9]+\/sock$/i.test(socket)
  )
    throw Error('Expected a private disposable local PostgreSQL test socket');
  await initDb(
    socket
      ? 'postgresql://postgres@localhost/venaryo_episode_optin_fixture?host=' +
          encodeURIComponent(socket)
      : 'sqlite://' + join(dir, 'fixture.db')
  );
  await initialiseConfig();
});
after(async () => {
  await closeDb();
  if (dir) await rm(dir, { recursive: true, force: true });
});
async function create() {
  const { uuid } = await UserRepository.createUser(
    {
      presets: [],
      checkOwned: true,
      formatter: { id: 'gdrive' },
      sortCriteria: { global: [] },
      profiles: [
        { id: '', name: 'Owner' },
        { id: 'viewer', name: 'Viewer' },
        { id: 'sibling', name: 'Sibling' },
      ],
    },
    password
  );
  return uuid;
}
async function seed(uuid: string, profile: string) {
  await getDb().exec(
    'INSERT INTO episode_preferences(uuid,profile,language,resolution,webhook) VALUES(?,?,?,?,?)',
    [uuid, profile, 'Portuguese', '720p', 'opaque-test-webhook']
  );
  await getDb().exec(
    'INSERT INTO viewer_interests(uuid,profile,item,followed,changed) VALUES(?,?,?,?,?)',
    [uuid, profile, 'series', 1, 1]
  );
  await getDb().exec(
    'INSERT INTO episode_alerts(uuid,profile,item,episode,id,title,body,created,discord_target,discord_due,discord_attempts) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
    [
      uuid,
      profile,
      'series',
      'episode',
      uuid + ':' + profile,
      'Fixture',
      'S1E1',
      2,
      'opaque-target',
      3,
      2,
    ]
  );
  await getDb().exec(
    'INSERT INTO watch_state(uuid,persona,item_key,kind,media_type,base_id,played,favorite) VALUES(?,?,?,?,?,?,1,1)',
    [uuid, profile, 'series', 'series', 'series', 'tt1234567']
  );
}
async function check(uuid: string, profile: string, opted: boolean) {
  const db = getDb();
  const pref = await db.one(
    'SELECT webhook,language,resolution FROM episode_preferences WHERE uuid=? AND profile=?',
    [uuid, profile]
  );
  const alert = await db.one(
    'SELECT discord_target,discord_due,discord_attempts FROM episode_alerts WHERE uuid=? AND profile=?',
    [uuid, profile]
  );
  assert.equal(pref.webhook, opted ? 'opaque-test-webhook' : null);
  assert.equal(pref.language, 'Portuguese');
  assert.equal(pref.resolution, '720p');
  assert.equal(alert.discord_target, opted ? 'opaque-target' : null);
  assert.equal(
    alert.discord_due === null ? null : Number(alert.discord_due),
    opted ? 3 : null
  );
  assert.equal(Number(alert.discord_attempts), 2);
  assert.equal(
    await db.count(
      'SELECT COUNT(*) FROM watch_state WHERE uuid=? AND persona=? AND favorite=1 AND played=1',
      [uuid, profile]
    ),
    1
  );
  assert.equal(
    await db.count(
      'SELECT COUNT(*) FROM viewer_interests WHERE uuid=? AND profile=?',
      [uuid, profile]
    ),
    1
  );
}
it(
  'revokes externally delivered alerts only for removed and resurrected profile IDs without losing personal history',
  async () => {
    const uuid = await create();
    const other = await create();
    for (const profile of ['', 'viewer', 'sibling']) await seed(uuid, profile);
    await seed(other, 'viewer');
    let saved = (await UserRepository.getRawUser(uuid, password))!;
    const original = structuredClone(saved);
    saved.profiles!.find((p) => p.id === 'viewer')!.name = 'Renamed';
    await settingsStore.set(
      'jellyfin.deniedViewers',
      [uuid + ':viewer'],
      'test'
    );
    await UserRepository.updateUser(uuid, password, saved);
    await check(uuid, 'viewer', true);
    await settingsStore.set('jellyfin.deniedViewers', [], 'test');

    saved = (await UserRepository.getRawUser(uuid, password))!;
    saved.profiles = saved.profiles!.filter((p) => p.id === 'sibling');
    // A failed save cannot commit either the profile edit or the consent change.
    const db = getDb();
    const tx = db.tx.bind(db);
    db.tx = async (fn) =>
      tx(async (inner) => {
        await fn(inner);
        throw Error('Fixture rollback');
      });
    try {
      await assert.rejects(
        UserRepository.updateUser(
          uuid,
          password,
          structuredClone(saved),
          'restore'
        )
      );
    } finally {
      db.tx = tx;
    }
    await check(uuid, 'viewer', true);
    assert.equal(
      (await UserRepository.getRawUser(uuid, password))!.profiles!.some(
        (p) => p.id === 'viewer'
      ),
      true
    );

    await UserRepository.updateUser(uuid, password, saved, 'restore');
    await check(uuid, 'viewer', false);
    await check(uuid, 'sibling', true);
    await check(uuid, '', true);
    await check(other, 'viewer', true);

    // Simulate pre-upgrade rows left by an old removal before re-adding its ID.
    await seed(uuid, 'orphan');
    original.profiles!.push({ id: 'orphan', name: 'Old profile' });
    await UserRepository.updateUser(uuid, password, original, 'restore');
    await check(uuid, 'viewer', false);
    await check(uuid, 'orphan', false);
    await check(uuid, 'sibling', true);
    await check(uuid, '', true);
    await check(other, 'viewer', true);

    // Explicit new opt-in on a live profile survives future unrelated saves.
    await db.exec(
      "UPDATE episode_preferences SET webhook='opaque-test-webhook' WHERE uuid=? AND profile='viewer'",
      [uuid]
    );
    await db.exec(
      "UPDATE episode_alerts SET discord_due=3,discord_target='opaque-target' WHERE uuid=? AND profile='viewer'",
      [uuid]
    );
    saved = (await UserRepository.getRawUser(uuid, password))!;
    saved.profiles!.find((p) => p.id === 'sibling')!.name = 'New sibling name';
    await UserRepository.updateUser(uuid, password, saved);
    await check(uuid, 'viewer', true);
  },
  { timeout: 30000 }
);
