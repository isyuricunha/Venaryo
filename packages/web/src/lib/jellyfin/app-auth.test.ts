/* eslint-disable lingui/no-unlocalized-strings -- local auth contract fixtures */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import {
  appClient,
  beginAppSignIn,
  cancelAppSignIn,
  clearAppVerifier,
  discordSignInUrl,
  takeAppVerifier,
} from './app-auth';

const base = 'https://fixture.test/jellyfin/u/demo';
const origin = new URL(base).origin;
const other = 'https://other.test';
const key = 'aiostreams-app-auth';

function memory(fail = false) {
  const rows = new Map<string, string>();
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => rows.get(k) ?? null,
      setItem: (k: string, v: string) => {
        if (fail) throw new Error('blocked');
        rows.set(k, v);
      },
      removeItem: (k: string) => rows.delete(k),
    },
  });
  return {
    rows,
    restore() {
      if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
      else Reflect.deleteProperty(globalThis, 'localStorage');
    },
  };
}

test('browser link has no native state; native challenge is bound to its selected server', async () => {
  const fixture = memory();
  try {
    const normal = new URL(discordSignInUrl(base, '/index.html'));
    assert.equal(normal.origin, origin);
    assert.equal(normal.searchParams.has('client'), false);
    assert.equal(normal.searchParams.has('code_challenge'), false);
    assert.equal(fixture.rows.size, 0);
    const start = await beginAppSignIn(
      base,
      '/index.html',
      'desktop',
      new AbortController().signal
    );
    assert.ok(start);
    const url = new URL(start);
    const verifier = takeAppVerifier(origin);
    assert.ok(verifier);
    assert.equal(url.searchParams.get('client'), 'desktop');
    assert.equal(
      url.searchParams.get('code_challenge'),
      createHash('sha256').update(verifier).digest('base64url')
    );
    assert.ok(!start.includes(verifier));
    assert.equal(takeAppVerifier(other), null);
    assert.equal(takeAppVerifier('https://someone@fixture.test/'), null);
    assert.equal(clearAppVerifier(other, verifier), false);
    assert.equal(takeAppVerifier(origin), verifier);
    assert.equal(clearAppVerifier(origin, verifier), true);
    assert.equal(takeAppVerifier(origin), null);
  } finally {
    fixture.restore();
  }
});

test('explicit restart supersedes the first attempt; canceled preparations leave it intact', async () => {
  const fixture = memory();
  try {
    const live = new AbortController();
    await beginAppSignIn(base, '/', 'android', live.signal);
    const first = takeAppVerifier(origin);
    assert.ok(first);
    const canceled = new AbortController();
    canceled.abort();
    assert.equal(
      await beginAppSignIn(other, '/', 'desktop', canceled.signal),
      null
    );
    assert.equal(takeAppVerifier(base), first);
    await beginAppSignIn(base, '/', 'android', live.signal);
    const next = takeAppVerifier(origin);
    assert.ok(next);
    assert.notEqual(next, first);
    assert.equal(clearAppVerifier(origin, first), false);
    assert.equal(takeAppVerifier(base), next);
    const row = JSON.parse(fixture.rows.get(key)!);
    fixture.rows.set(key, JSON.stringify({ ...row, at: Date.now() - 600001 }));
    assert.equal(takeAppVerifier(origin), null);
    assert.equal(fixture.rows.has(key), false);
  } finally {
    fixture.restore();
  }
});

test('a blocked storage write never produces a native OAuth URL; host names remain compatible', async () => {
  assert.deepEqual(
    ['desktop', 'jellyfin-desktop', 'android-app', 'browser'].map(appClient),
    ['desktop', 'desktop', 'android', null]
  );
  const fixture = memory(true);
  try {
    await assert.rejects(
      beginAppSignIn(base, '/', 'desktop', new AbortController().signal),
      /App sign-in unavailable/
    );
    assert.equal(fixture.rows.size, 0);
  } finally {
    fixture.restore();
  }
});

test('explicit cancellation wins over a pending digest and callback while a newer login remains usable', async () => {
  const fixture = memory();
  const signal = new AbortController().signal;
  try {
    await beginAppSignIn(base, '/', 'desktop', signal);
    const first = takeAppVerifier(base)!;
    cancelAppSignIn();
    assert.equal(clearAppVerifier(origin, first), false);
    assert.equal(takeAppVerifier(base), null);

    const preparing = beginAppSignIn(base, '/', 'desktop', signal);
    cancelAppSignIn();
    assert.equal(await preparing, null);
    assert.equal(takeAppVerifier(base), null);

    const earlier = beginAppSignIn(base, '/', 'desktop', signal);
    const newest = beginAppSignIn(other, '/', 'desktop', signal);
    assert.equal(await earlier, null);
    assert.ok(await newest);
    const verifier = takeAppVerifier(other);
    assert.ok(verifier);
    assert.equal(takeAppVerifier(base), null);
    assert.equal(clearAppVerifier(origin, first), false);
    assert.equal(takeAppVerifier(other), verifier);
  } finally {
    fixture.restore();
  }
});
