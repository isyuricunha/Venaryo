import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { before, after, it } from 'node:test';
import { AuthTokensRepository, closeDb, getDb, initDb } from '../../index.js';
import { sql } from '../sql.js';

let directory: string;
before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'venaryo-invite-token-'));
  await initDb(`sqlite://${join(directory, 'db.sqlite')}`);
});
after(async () => {
  await closeDb();
  if (directory) await rm(directory, { recursive: true, force: true });
});
const create = () =>
  AuthTokensRepository.create('invite', {
    delivery: 'link',
    email: '',
    ttlMs: 60_000,
    createdBy: 'fixture',
  });

it('stores only hash and explicit delivery; old email callers keep default delivery', async () => {
  const invite = await create();
  assert.match(invite.token, /^[A-Za-z0-9_-]{43}$/);
  const row = await AuthTokensRepository.findValid(invite.token, 'invite');
  assert.equal(row?.delivery, 'link');
  assert.equal(row?.email, '');
  assert.equal(
    row?.token_hash,
    createHash('sha256').update(invite.token).digest('hex')
  );
  assert.notEqual(row?.token_hash, invite.token);
  const legacy = await AuthTokensRepository.create('invite', {
    email: 'test@example.invalid',
    ttlMs: 30_000,
    createdBy: 'fixture',
  });
  assert.equal(
    (await AuthTokensRepository.findValid(legacy.token, 'invite'))?.delivery,
    'email'
  );
  await assert.rejects(
    AuthTokensRepository.create('password-reset', {
      delivery: 'link',
      email: '',
      ttlMs: 30_000,
      createdBy: 'fixture',
    })
  );
});

it('claims exactly once and rejects an attempt after expiry or revocation', async () => {
  const invite = await create();
  assert.deepEqual(
    (
      await Promise.all(
        [1, 2, 3].map(() => AuthTokensRepository.markUsed(invite.id))
      )
    ).sort(),
    [false, false, true]
  );
  assert.equal(
    await AuthTokensRepository.findValid(invite.token, 'invite'),
    null
  );
  assert.equal(await AuthTokensRepository.revoke(invite.id, 'invite'), false);
  // A different create must not erase claims still being applied.
  const other = await create();
  await AuthTokensRepository.restore(invite.id);
  assert(await AuthTokensRepository.findValid(invite.token, 'invite'));
  assert(await AuthTokensRepository.revoke(invite.id, 'invite'));
  assert.equal(await AuthTokensRepository.markUsed(invite.id), false);
  assert.equal(
    await AuthTokensRepository.findValid(invite.token, 'invite'),
    null
  );
  await getDb().exec(
    sql`UPDATE auth_tokens SET expires_at = ${Date.now() - 1} WHERE id = ${other.id}`
  );
  assert.equal(await AuthTokensRepository.markUsed(other.id), false);
  assert.equal(
    await AuthTokensRepository.findValid(other.token, 'invite'),
    null
  );
});

it('linearizes claiming and revocation', async () => {
  const invite = await create();
  const outcomes = await Promise.all([
    AuthTokensRepository.markUsed(invite.id),
    AuthTokensRepository.revoke(invite.id, 'invite'),
  ]);
  assert.equal(outcomes.filter(Boolean).length, 1);
  assert.equal(
    await AuthTokensRepository.findValid(invite.token, 'invite'),
    null
  );
});
