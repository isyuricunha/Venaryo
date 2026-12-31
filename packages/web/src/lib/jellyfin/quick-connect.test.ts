/* eslint-disable lingui/no-unlocalized-strings -- synthetic test data */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  finishQuickConnect,
  linkedQuickConnectEnabled,
  quickConnectLogin,
  quickConnectRequestOptions,
  quickConnectTarget,
} from './quick-connect';
import {
  clearCredentials,
  readCredentials,
  resumeSharedBase,
  saveCredentials,
} from './credentials';

const origin = 'https://player.example.test';
const shared = origin + '/jellyfin';
const picker = shared + '/u/stream';

test('linked Quick Connect uses the same root for initiation, polling and redemption', async () => {
  const target = quickConnectTarget(picker, true);
  assert.equal(target, shared);
  const calls: string[] = [];
  const result = await quickConnectLogin(
    picker,
    true,
    'fixture-secret',
    async (address, secret) => {
      calls.push(address);
      assert.equal(address, target);
      assert.equal(secret, 'fixture-secret');
      return { token: 'session', userId: 'guest-id', serverId: 'server' };
    }
  );
  assert.deepEqual(calls, [shared]);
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
      resumeSharedBase(shared + '/u/unrelated', origin),
      shared + '/u/unrelated'
    );
    clearCredentials(shared);
    assert.equal(resumeSharedBase(picker, origin), picker);
  } finally {
    Reflect.deleteProperty(globalThis, 'localStorage');
  }
});

test('ordinary, personal, legacy, stock and malformed addresses never broaden', async () => {
  for (const [base, enabled] of [
    [picker, false],
    [shared, true],
    [shared + '/p/private', true],
    [shared + '/uuid/encrypted', true],
    [origin, true],
    [picker + '?redirect=elsewhere', true],
    [picker + '#fragment', true],
    ['https://viewer:secret@player.example.test/jellyfin/u/stream', true],
    ['not-a-url', true],
  ] as const) {
    assert.equal(quickConnectTarget(base, enabled), base);
    let calls = 0;
    await assert.rejects(
      quickConnectLogin(base, enabled, 'fixture-secret', async (address) => {
        calls++;
        assert.equal(address, base);
        throw new Error('denied');
      }),
      /denied/
    );
    assert.equal(calls, 1);
  }
});

test('only a finite positive numeric capability can broaden a nonpersonal alias', () => {
  assert.equal(linkedQuickConnectEnabled(1, false), true);
  assert.equal(linkedQuickConnectEnabled(1, true), false);
  for (const feature of [
    undefined,
    null,
    0,
    -1,
    NaN,
    Infinity,
    '1',
    'false',
    true,
    {},
  ])
    assert.equal(linkedQuickConnectEnabled(feature, false), false);
  assert.deepEqual(quickConnectRequestOptions(picker, shared), {
    redirect: 'error',
  });
  assert.deepEqual(quickConnectRequestOptions(picker, picker), {});
  assert.deepEqual(quickConnectRequestOptions(shared, shared), {});
});

test('late redemption after Back or session change is discarded, not adopted', async () => {
  const controller = new AbortController();
  let resolve!: (auth: { token: string }) => void;
  const delayed = new Promise<{ token: string }>((done) => {
    resolve = done;
  });
  const applied: string[] = [];
  const discarded: [string, string][] = [];
  let calls = 0;
  const finish = finishQuickConnect(
    shared,
    'fixture-secret',
    async (address, secret) => {
      calls++;
      assert.equal(address, shared);
      assert.equal(secret, 'fixture-secret');
      return delayed;
    },
    () => !controller.signal.aborted,
    (_target, auth) => applied.push(auth.token),
    async (target, auth) => {
      discarded.push([target, auth.token]);
    }
  );
  assert.equal(calls, 1);
  controller.abort();
  resolve({ token: 'minted-session' });
  await finish;
  assert.deepEqual(applied, []);
  assert.deepEqual(discarded, [[shared, 'minted-session']]);
  await finishQuickConnect(
    shared,
    'fixture-secret',
    async () => {
      throw new Error('canceled redemption must not submit');
    },
    () => !controller.signal.aborted,
    () => assert.fail('canceled redemption must not adopt'),
    async () => assert.fail('no minted session to discard')
  );
});

test('successful redemption adopts once without discard; busy failures can retry', async () => {
  let calls = 0;
  const adopted: [string, string][] = [];
  const redeem = async () => {
    if (++calls === 1) throw new Error('503 fixture');
    return { token: 'new-session' };
  };
  const attempt = () =>
    finishQuickConnect(
      shared,
      'fixture-secret',
      redeem,
      () => true,
      (target, auth) => adopted.push([target, auth.token]),
      async () => assert.fail('active redemption must not discard')
    );
  await assert.rejects(attempt(), /503 fixture/);
  await attempt();
  assert.equal(calls, 2);
  assert.deepEqual(adopted, [[shared, 'new-session']]);
});
