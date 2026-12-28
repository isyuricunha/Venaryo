import assert from 'node:assert/strict';
import { it } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initialiseConfig } from '../../config/index.js';
import { closeDb, initDb } from '../db.js';
import { UserRepository } from './users.js';

it('reads viewer and committed parent revision together and invalidates on parent update or disable', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'download-revision-fixture-'));
  try {
    const db = await initDb('sqlite://' + join(dir, 'fixture.db'));
    await initialiseConfig();
    await db.exec(
      "INSERT INTO users(uuid,password_hash,config,config_salt,config_revision) VALUES('parent','fixture','fixture','fixture','p1')"
    );
    await db.exec(
      "INSERT INTO users(uuid,password_hash,config,config_salt,config_revision,parent_uuid) VALUES('child','fixture','fixture','fixture','c1','parent')"
    );
    assert.deepEqual(
      await UserRepository.getConfigRevisionWithParent('child'),
      { revision: 'c1', parentUuid: 'parent', parentRevision: 'p1' }
    );
    await db.exec("UPDATE users SET config_revision='p2' WHERE uuid='parent'");
    assert.deepEqual(
      await UserRepository.getConfigRevisionWithParent('child'),
      { revision: 'c1', parentUuid: 'parent', parentRevision: 'p2' }
    );
    await db.exec("UPDATE users SET legacy_disabled=1 WHERE uuid='parent'");
    assert.deepEqual(
      await UserRepository.getConfigRevisionWithParent('child'),
      { revision: 'c1', parentUuid: 'parent', parentRevision: null }
    );
    await db.exec("UPDATE users SET legacy_disabled=1 WHERE uuid='child'");
    assert.equal(
      await UserRepository.getConfigRevisionWithParent('child'),
      null
    );
  } finally {
    await closeDb();
    await rm(dir, { recursive: true, force: true });
  }
});
