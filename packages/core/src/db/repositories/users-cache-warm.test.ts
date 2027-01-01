import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { config, initialiseConfig } from '../../config/index.js';
import { deriveKey, encryptString, getTextHash } from '../../utils/crypto.js';
import { closeDb, initDb } from '../db.js';
import { sql } from '../sql.js';
import { ConfigProfileRepository } from './config-profiles.js';
import { UserRepository } from './users.js';

test('cache warm discovery uses native credentials and strict live inheritance without touching activity', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'venaryo-warm-users-'));
  t.after(async () => {
    await closeDb();
    await rm(directory, { recursive: true, force: true });
  });
  const db = await initDb(`sqlite://${join(directory, 'fixture.sqlite')}`);
  await initialiseConfig();
  const owner = '00000000-0000-4000-8000-000000000010';
  const viewer = '00000000-0000-4000-8000-000000000020';
  const legacy = '00000000-0000-4000-8000-000000000030';
  const disabled = '00000000-0000-4000-8000-000000000040';
  const stamp = '2000-01-01 00:00:00';
  const password = 'fixture-only config password';
  const token = encryptString(password);
  assert(token.success);
  const { key, salt } = await deriveKey(
    `${password}:${config.bootstrap.secretKey}`
  );
  const hash = await getTextHash(password);

  const save = async (
    uuid: string,
    value: unknown,
    revision: string,
    stored: string | null = token.data,
    legacyDisabled = 0
  ) => {
    const encrypted = encryptString(JSON.stringify(value), key);
    assert(encrypted.success);
    // Deliberately omit relational parent_uuid to cover older parents only
    // represented in the encrypted child config.
    await db.exec(sql`INSERT INTO users
      (uuid, config, config_salt, password_hash, config_revision,
       encrypted_password, legacy_disabled, accessed_at)
      VALUES (${uuid}, ${encrypted.data}, ${salt}, ${hash},
        ${revision}, ${stored}, ${legacyDisabled}, ${stamp})`);
  };

  await save(
    owner,
    {
      presets: [
        { instanceId: 'safe', type: 'cinemeta', enabled: true, options: {} },
      ],
    },
    'o1'
  );
  await save(viewer, { parentConfig: { uuid: owner } }, 'v1');
  await save(legacy, {}, 'l1', null);
  await save(disabled, {}, 'd1', token.data, 1);

  assert.deepEqual(await UserRepository.listCacheWarmConfigIds('', 2), [
    owner,
    viewer,
  ]);
  assert.deepEqual(await UserRepository.listCacheWarmConfigIds(viewer, 8), [
    legacy,
  ]);
  assert.equal(await UserRepository.getCacheWarmConfig(legacy), null);
  assert.equal(await UserRepository.getCacheWarmConfig(disabled), null);

  const snapshot = await UserRepository.getCacheWarmConfig(viewer);
  assert(snapshot);
  assert.equal(snapshot.data.uuid, viewer);
  assert.equal(snapshot.data.presets?.[0]?.instanceId, 'safe');
  assert.equal(snapshot.revision, 'v1');
  assert.equal(snapshot.parentRevision, 'o1');
  assert.equal(snapshot.parentUuid, owner);
  assert.equal(
    await UserRepository.isCacheWarmConfigCurrent(viewer, 'v1', owner, 'o1'),
    true
  );

  await ConfigProfileRepository.save('fixture', {
    uuid: legacy,
    label: 'Fixture saved install',
    encryptedPassword: token.data,
  });
  assert(await UserRepository.getCacheWarmConfig(legacy));
  const badCredential = encryptString('wrong fixture password');
  assert(badCredential.success);
  assert.equal(
    await UserRepository.getCacheWarmConfig(viewer, badCredential.data),
    null
  );

  await db.exec(
    sql`UPDATE users SET config_revision = 'o2' WHERE uuid = ${owner}`
  );
  assert.equal(
    await UserRepository.isCacheWarmConfigCurrent(viewer, 'v1', owner, 'o1'),
    false
  );
  assert.equal(
    (await UserRepository.getCacheWarmConfig(viewer))?.parentRevision,
    'o2'
  );
  await db.exec(
    sql`UPDATE users SET legacy_disabled = 1 WHERE uuid = ${owner}`
  );
  assert.equal(await UserRepository.getCacheWarmConfig(viewer), null);
  assert.equal(
    await UserRepository.isCacheWarmConfigCurrent(viewer, 'v1', owner, 'o2'),
    false
  );
  const rows = await db.query<{ accessed_at: string }>(
    sql`SELECT accessed_at FROM users`
  );
  assert.deepEqual(
    rows.map(({ accessed_at }) => accessed_at),
    Array(4).fill(stamp)
  );
});
