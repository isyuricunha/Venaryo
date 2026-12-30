/* eslint-disable lingui/no-unlocalized-strings -- synthetic setting layers */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  profileOptIn,
  profileFlag,
  syncedFlag,
  syncPreferences,
  type Layer,
} from './store.js';
const key = 'autoPlayFirst';
const setting = syncedFlag(key, true, [], false);
function fixture(own?: string, inherited?: string): Layer {
  const saved: Record<string, string> = own === undefined ? {} : { [key]: own };
  const defaults: Record<string, string> =
    inherited === undefined ? {} : { [key]: inherited };
  return {
    own: () => saved,
    inherited: () => defaults,
    everyone: false,
    set(key, raw) {
      if (raw === undefined) delete saved[key];
      else saved[key] = raw;
    },
  };
}
test('unconfigured playback defaults to auto without overriding explicit opt-out or its legacy marker', () => {
  assert.equal(setting.read(fixture()), true);
  assert.equal(setting.read(fixture('0')), false);
  assert.equal(setting.read(fixture(undefined, '0')), false);
  assert.equal(setting.read(fixture('~', '1')), false);
  assert.equal(setting.read(fixture('1', '0')), true);
  const layer = fixture(undefined, '0');
  setting.write(true, layer);
  assert.equal(layer.own()[key], '1');
  setting.write(false, layer);
  assert.equal(setting.read(layer), false);
});

test('a profile must explicitly opt in; admin defaults do not submit any review for translation', () => {
  const saved: Record<string, string> = {};
  const layer = {
    own: () => saved,
    inherited: () => ({ testOptIn: '1' }),
    everyone: false,
    set(k: string, v: string | undefined) {
      if (v === undefined) delete saved[k];
      else saved[k] = v;
    },
  };
  const setting = profileOptIn('testOptIn');
  assert.equal(setting.read(layer), false);
  setting.write(true, layer);
  assert.equal(setting.read(layer), true);
  assert.equal(setting.read({ ...layer, everyone: true }), false);
  setting.write(false, layer);
  assert.equal(setting.read(layer), false);
});
test('the same user ID on a different server never bootstraps an external opt-in', async () => {
  const values = new Map<string, string>();
  const before = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => values.get(k) ?? null,
      setItem: (k: string, v: string) => values.set(k, v),
      removeItem: (k: string) => values.delete(k),
    },
  });
  try {
    const setting = profileOptIn('fixtureExternalOptIn');
    const clientA = {
      base: 'https://a.example',
      get: async () => ({
        CustomPrefs: { saved: '1', fixtureExternalOptIn: '1' },
      }),
      post: async () => ({}),
    };
    const clientB = {
      base: 'https://b.example',
      get: async () => ({ CustomPrefs: { saved: '1' } }),
      post: async () => ({}),
    };
    const go = (c: typeof clientA | typeof clientB) =>
      syncPreferences(
        c as unknown as Parameters<typeof syncPreferences>[0],
        'same'
      );
    const leaveA = go(clientA);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(setting.read(), true);
    leaveA();
    const leaveB = go(clientB);
    assert.equal(setting.read(), false);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(setting.read(), false);
    leaveB();
    const returnA = go(clientA);
    assert.equal(setting.read(), true);
    returnA();
  } finally {
    if (before) Object.defineProperty(globalThis, 'localStorage', before);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  }
});

function temporaryStorage() {
  const values = new Map<string, string>();
  const before = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => values.get(k) ?? null,
      setItem: (k: string, v: string) => values.set(k, v),
      removeItem: (k: string) => values.delete(k),
    },
  });
  return {
    values,
    restore() {
      if (before) Object.defineProperty(globalThis, 'localStorage', before);
      else Reflect.deleteProperty(globalThis, 'localStorage');
    },
  };
}

type Prefs = { CustomPrefs: Record<string, string | null> };
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
const debounce = () => new Promise<void>((resolve) => setTimeout(resolve, 550));
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((ok, no) => {
    resolve = ok;
    reject = no;
  });
  return { promise, resolve, reject };
}

function connection(base: string, reply: Promise<Prefs>) {
  const posts: Prefs[] = [];
  const posted = deferred<Prefs>();
  const client = {
    base,
    get: () => reply,
    post: async (_path: string, body: Prefs) => {
      posts.push(body);
      posted.resolve(body);
    },
  };
  return {
    client: client as unknown as Parameters<typeof syncPreferences>[0],
    posts,
    posted,
  };
}

const translation = profileOptIn('fixtureReviewTranslation');
const reviews = profileOptIn('fixtureReviews');
const playback = syncedFlag('fixtureRetainedPlayback');

for (const delayed of [false, true]) {
  test(
    'initial GET ' +
      (delayed ? 'after' : 'before') +
      ' debounce preserves both opted-out and retained preferences',
    async () => {
      const mem = temporaryStorage();
      const reply = deferred<Prefs>();
      const conn = connection(
        'https://lagging-' + delayed + '.example',
        reply.promise
      );
      mem.values.set(
        'venaryo-profile-opt-ins:' +
          JSON.stringify([conn.client.base, 'profile']),
        JSON.stringify({ fixtureReviewTranslation: '1' })
      );
      const leave = syncPreferences(conn.client, 'profile');
      try {
        await settle();
        assert.equal(translation.read(), true);
        assert.equal(reviews.read(), false);
        translation.write(false);
        reviews.write(true);
        if (delayed) await debounce();
        assert.equal(conn.posts.length, 0, 'no partial POST before GET');
        reply.resolve({
          CustomPrefs: {
            saved: '1',
            fixtureReviewTranslation: '1',
            fixtureRetainedPlayback: '1',
            futureClientPreference: 'retained',
            futureNullable: null,
          },
        });
        await settle();
        assert.equal(translation.read(), false);
        assert.equal(reviews.read(), true);
        assert.equal(playback.read(), true);
        assert.deepEqual((await conn.posted.promise).CustomPrefs, {
          saved: '1',
          fixtureReviews: '1',
          fixtureRetainedPlayback: '1',
          futureClientPreference: 'retained',
          futureNullable: null,
        });
        assert.deepEqual(
          JSON.parse(
            mem.values.get(
              'venaryo-profile-opt-ins:' +
                JSON.stringify([conn.client.base, 'profile'])
            )!
          ),
          { fixtureReviews: '1' }
        );
        await settle();
        assert.equal(conn.posts.length, 1);
      } finally {
        leave();
        mem.restore();
      }
    }
  );
}

test('failed hydration and a profile switch never write an incomplete or another profile’s document', async () => {
  const mem = temporaryStorage();
  const a = deferred<Prefs>();
  const first = connection('https://scope.example', a.promise);
  const leaveA = syncPreferences(first.client, 'a');
  try {
    await settle();
    translation.write(true);
    await debounce();
    a.reject(Error('offline'));
    await settle();
    assert.equal(first.posts.length, 0);
    leaveA();

    // The same server and a different profile must not inherit A's queued edit.
    const b = connection(
      'https://scope.example',
      Promise.resolve({
        CustomPrefs: { saved: '1', fixtureRetainedPlayback: '1' },
      })
    );
    const leaveB = syncPreferences(b.client, 'b');
    try {
      await settle();
      assert.equal(translation.read(), false);
      assert.equal(playback.read(), true);
      assert.equal(b.posts.length, 0);
    } finally {
      leaveB();
    }

    const retry = connection(
      'https://scope.example',
      Promise.resolve({
        CustomPrefs: { saved: '1', fixtureRetainedPlayback: '1' },
      })
    );
    const leaveRetry = syncPreferences(retry.client, 'a');
    try {
      await settle();
      assert.equal(translation.read(), true);
      assert.equal(playback.read(), true);
      assert.deepEqual((await retry.posted.promise).CustomPrefs, {
        saved: '1',
        fixtureReviewTranslation: '1',
        fixtureRetainedPlayback: '1',
      });
      await settle();
      assert.equal(first.posts.length, 0);
      assert.equal(retry.posts.length, 1);
    } finally {
      leaveRetry();
    }
  } finally {
    leaveA();
    mem.restore();
  }
});

test('switching away during a still-pending GET defers that profile’s changes until its next verified hydration', async () => {
  const mem = temporaryStorage();
  const a = deferred<Prefs>();
  const first = connection('https://switch.example', a.promise);
  const leaveA = syncPreferences(first.client, 'a');
  try {
    translation.write(true);
    leaveA();
    const b = connection(
      'https://switch.example',
      Promise.resolve({
        CustomPrefs: { saved: '1', fixtureRetainedPlayback: '1' },
      })
    );
    const leaveB = syncPreferences(b.client, 'b');
    try {
      a.resolve({ CustomPrefs: { saved: '1' } });
      await settle();
      assert.equal(translation.read(), false);
      assert.equal(playback.read(), true);
      assert.equal(first.posts.length, 0);
      assert.equal(b.posts.length, 0);
    } finally {
      leaveB();
    }
    const retry = connection(
      'https://switch.example',
      Promise.resolve({
        CustomPrefs: { saved: '1', fixtureRetainedPlayback: '1' },
      })
    );
    const leaveRetry = syncPreferences(retry.client, 'a');
    try {
      assert.deepEqual((await retry.posted.promise).CustomPrefs, {
        saved: '1',
        fixtureReviewTranslation: '1',
        fixtureRetainedPlayback: '1',
      });
      await settle();
    } finally {
      leaveRetry();
    }
  } finally {
    leaveA();
    mem.restore();
  }
});

test('a GET completing after logout cannot republish settings or send a pending write', async () => {
  const mem = temporaryStorage();
  const a = deferred<Prefs>();
  const conn = connection('https://logout.example', a.promise);
  const leave = syncPreferences(conn.client, 'profile');
  try {
    await settle();
    translation.write(true);
    leave();
    a.resolve({ CustomPrefs: { saved: '1', fixtureRetainedPlayback: '1' } });
    await settle();
    assert.equal(translation.read(), false);
    assert.equal(playback.read(), false);
    assert.equal(conn.posts.length, 0);
  } finally {
    leave();
    mem.restore();
  }
});

test('default-on reviews wait for hydration, preserve opt-out and never inherit across profiles', async () => {
  const mem = temporaryStorage();
  const feature = profileFlag('fixtureReviewDefaultOn', true);
  const reply = deferred<Prefs>();
  const conn = connection('https://review-default.example', reply.promise);
  const leave = syncPreferences(conn.client, 'a');
  try {
    assert.equal(feature.read(), false, 'do not translate before hydration');
    reply.resolve({ CustomPrefs: { saved: '1' } });
    await settle();
    assert.equal(feature.read(), true);
    feature.write(false);
    assert.equal(feature.read(), false);
    assert.equal(
      (await conn.posted.promise).CustomPrefs.fixtureReviewDefaultOn,
      '0'
    );
    assert.deepEqual(
      JSON.parse(
        mem.values.get(
          'venaryo-profile-opt-ins:' + JSON.stringify([conn.client.base, 'a'])
        )!
      ),
      { fixtureReviewDefaultOn: '0' }
    );
    leave();

    const first = connection(
      conn.client.base,
      Promise.resolve({
        CustomPrefs: { saved: '1', fixtureReviewDefaultOn: '0' },
      })
    );
    const leaveFirst = syncPreferences(first.client, 'a');
    try {
      await settle();
      assert.equal(feature.read(), false);
      assert.equal(first.posts.length, 0);
      feature.write(true);
      assert.equal(feature.read(), true);
      assert.equal(
        (await first.posted.promise).CustomPrefs.fixtureReviewDefaultOn,
        '1'
      );
    } finally {
      leaveFirst();
    }

    const b = connection(
      conn.client.base,
      Promise.resolve({
        CustomPrefs: { saved: '1' },
      })
    );
    const leaveB = syncPreferences(b.client, 'b');
    try {
      assert.equal(feature.read(), false);
      await settle();
      assert.equal(feature.read(), true);
      assert.equal(b.posts.length, 0);
    } finally {
      leaveB();
    }

    const sameIdElsewhere = connection(
      'https://another-review.example',
      Promise.resolve({
        CustomPrefs: { saved: '1', fixtureReviewDefaultOn: '0' },
      })
    );
    const leaveElsewhere = syncPreferences(sameIdElsewhere.client, 'a');
    try {
      assert.equal(feature.read(), false);
      await settle();
      assert.equal(feature.read(), false);
      assert.equal(sameIdElsewhere.posts.length, 0);
    } finally {
      leaveElsewhere();
    }
    assert.equal(feature.read(), false);
  } finally {
    leave();
    mem.restore();
  }
});

test('default-on review settings remain explicit and are not server-wide controls', () => {
  const feature = profileFlag(key, true);
  const layer = fixture(undefined, '0');
  assert.equal(feature.read(layer), true);
  feature.write(false, layer);
  assert.equal(layer.own()[key], '0');
  assert.equal(feature.read(layer), false);
  const everyone = { ...fixture(), everyone: true };
  assert.equal(feature.read(everyone), false);
  feature.write(true, everyone);
  assert.deepEqual(everyone.own(), {});
});
