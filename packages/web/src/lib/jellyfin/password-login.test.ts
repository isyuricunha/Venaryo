/* eslint-disable lingui/no-unlocalized-strings -- synthetic test data */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { passwordLogin } from './password-login';
import {
  clearCredentials,
  readCredentials,
  resumeSharedBase,
  saveCredentials,
} from './credentials';

const origin = 'https://player.example.test';
const shared = origin + '/jellyfin';
const picker = shared + '/u/stream';
const denied = new Error('Invalid username or password');
const invalid = (error: unknown) => error === denied;

test('a linked account signs in and resumes on the API that issued its token', async () => {
  const calls: string[] = [];
  const result = await passwordLogin(
    picker,
    true,
    'Guest',
    async (base, name) => {
      calls.push(base);
      if (base === picker) throw denied;
      assert.equal(name, 'guest');
      return { token: 'session', userId: 'guest-id', serverId: 'server' };
    },
    invalid
  );
  assert.deepEqual(calls, [picker, shared]);
  assert.equal(result.target, shared);
  const values = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => values.get(key),
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    },
  });
  try {
    saveCredentials(result.target, { ...result.auth, entryBase: picker });
    assert.equal(readCredentials(picker), null);
    assert.equal(resumeSharedBase(picker, origin), shared);
    assert.equal(
      resumeSharedBase(shared + '/u/other', origin),
      shared + '/u/other'
    );
    clearCredentials(shared);
    assert.equal(resumeSharedBase(picker, origin), picker);
  } finally {
    Reflect.deleteProperty(globalThis, 'localStorage');
  }
});

test('existing profiles stay on the picker and other failures never retry', async () => {
  assert.equal(
    (await passwordLogin(picker, true, 'Viewer', async () => 'ok', invalid))
      .target,
    picker
  );
  for (const [base, enabled, error] of [
    [picker, false, denied],
    [shared + '/p/private', true, denied],
    [picker, true, new Error('PIN required')],
    [picker, true, new Error('Rate limited')],
  ] as const) {
    let calls = 0;
    await assert.rejects(
      passwordLogin(
        base,
        enabled,
        'guest',
        async () => {
          calls++;
          throw error;
        },
        invalid
      ),
      error
    );
    assert.equal(calls, 1);
  }
});
