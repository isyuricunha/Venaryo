/* eslint-disable lingui/no-unlocalized-strings -- synthetic setting layers */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  profileOptIn,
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

test('a stale initial preference GET cannot restore an explicitly withdrawn opt-in or erase a new opt-in', async () => {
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
  const setting = profileOptIn('fixtureReviewTranslation');
  const reviews = profileOptIn('fixtureReviews');
  let answer!: (value: { CustomPrefs: Record<string, string> }) => void;
  let posted!: (prefs: Record<string, string>) => void;
  const reply = new Promise<{ CustomPrefs: Record<string, string> }>(
    (resolve) => {
      answer = resolve;
    }
  );
  const saved = new Promise<Record<string, string>>((resolve) => {
    posted = resolve;
  });
  const client = {
    base: 'https://lagging.example',
    get: () => reply,
    post: async (
      _path: string,
      body: { CustomPrefs: Record<string, string> }
    ) => posted(body.CustomPrefs),
  };
  values.set(
    'venaryo-profile-opt-ins:' + JSON.stringify([client.base, 'profile']),
    JSON.stringify({ fixtureReviewTranslation: '1' })
  );
  const leave = syncPreferences(
    client as unknown as Parameters<typeof syncPreferences>[0],
    'profile'
  );
  try {
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(setting.read(), true);
    assert.equal(reviews.read(), false);
    setting.write(false);
    reviews.write(true);
    // Delay the initial response until after our explicit changes are saved.
    assert.deepEqual(await saved, { fixtureReviews: '1', saved: '1' });
    answer({ CustomPrefs: { saved: '1', fixtureReviewTranslation: '1' } });
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(setting.read(), false);
    assert.equal(reviews.read(), true);
    assert.deepEqual(
      JSON.parse(
        values.get(
          'venaryo-profile-opt-ins:' + JSON.stringify([client.base, 'profile'])
        )!
      ),
      { fixtureReviews: '1' }
    );
  } finally {
    leave();
    if (before) Object.defineProperty(globalThis, 'localStorage', before);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  }
});
