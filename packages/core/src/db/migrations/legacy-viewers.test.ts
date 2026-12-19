import assert from 'node:assert/strict';
import { it } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { config, initialiseConfig } from '../../config/index.js';
import { deriveKey, encryptString, getTextHash } from '../../utils/crypto.js';
import { closeDb, initDb } from '../db.js';
import { runMigrations } from './runner.js';
import { UserRepository } from '../repositories/users.js';
import { ConfigSessionRepository } from '../repositories/config-sessions.js';

it('preserves a disabled viewer across migrations, even with a valid password and session', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'viewer-migration-'));
  try {
    const db = await initDb('sqlite://' + join(dir, 'test.sqlite'));
    await initialiseConfig();
    const uuid = 'da1dd716-9829-4fb6-99f1-8dfcd313ca17';
    const password = 'fixture-credential';
    const { key, salt } = await deriveKey(
      password + ':' + config.bootstrap.secretKey
    );
    const sealed = encryptString(JSON.stringify({ presets: [] }), key);
    assert(sealed.success);
    await db.exec(
      'INSERT INTO users(uuid,config,config_salt,password_hash) VALUES(?,?,?,?)',
      [uuid, sealed.data, salt, await getTextHash(password)]
    );
    assert(await UserRepository.verifyUser(uuid, password));
    const session = await ConfigSessionRepository.create(uuid, password, true);
    assert(await ConfigSessionRepository.resolve(session.token));
    await db.exec(
      'CREATE TABLE viewer_accounts(uuid TEXT PRIMARY KEY,enabled INTEGER NOT NULL)'
    );
    await db.exec('INSERT INTO viewer_accounts VALUES(?,0)', [uuid]);
    await db.exec(
      "INSERT INTO _migrations(id,name) VALUES(61,'viewer_accounts'),(63,'viewer_smtp')"
    );
    await db.exec('DELETE FROM _migrations WHERE id=67');
    await db.exec('ALTER TABLE users DROP COLUMN legacy_disabled');
    await db.exec(
      'CREATE TABLE viewer_smtp(owner TEXT PRIMARY KEY,sealed_config TEXT)'
    );
    await db.exec("INSERT INTO viewer_smtp VALUES('unknown','invalid')");
    await assert.rejects(runMigrations(db));
    assert.equal(
      await db.count('SELECT COUNT(*) AS count FROM _migrations WHERE id=67'),
      0
    );
    // An explicit new destination must win over a stale legacy relay.
    await db.exec("INSERT INTO settings(key,value) VALUES('mail.host',?)", [
      JSON.stringify('smtp.example.org'),
    ]);
    await runMigrations(db);
    await runMigrations(db);
    await assert.rejects(UserRepository.verifyUser(uuid, password));
    await assert.rejects(UserRepository.getRawUser(uuid, password, false));
    assert.equal(await UserRepository.getConfigRevision(uuid), null);
    assert.equal(await ConfigSessionRepository.resolve(session.token), null);
    await assert.rejects(ConfigSessionRepository.create(uuid, password, true));
    assert.equal(
      await db.count(
        "SELECT COUNT(*) AS count FROM settings WHERE key='mail.password'"
      ),
      0
    );
  } finally {
    await closeDb();
    await rm(dir, { recursive: true, force: true });
  }
});
