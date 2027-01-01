import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import '../index.js';
import { closeDb, initDb } from '../db/db.js';
import { describeSettings, settingsStore } from './index.js';

const scopeKey = 'resources.warm.scope';
const enabledKey = 'resources.warm.enabled';
const aliasesKey = 'resources.warm.aliases';
const profileKey = 'resources.warm.profile';
const scopeEnv = 'VENARYO_CACHE_WARM_SCOPE';

test('cache warm scope is opt-in and resolves through the real settings store', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'venaryo-cache-warm-settings-'));
  const envKeys = [
    'VENARYO_CACHE_WARM_ENABLED',
    'VENARYO_CACHE_WARM_ALIASES',
    'VENARYO_CACHE_WARM_PROFILE',
    'VENARYO_CACHE_WARM_INTERVAL_SECONDS',
    'CATALOG_CACHE_TTL',
    'META_CACHE_TTL',
    scopeEnv,
  ];
  const before = new Map(envKeys.map((key) => [key, process.env[key]]));
  for (const key of envKeys) delete process.env[key];
  t.after(async () => {
    await closeDb();
    await rm(dir, { recursive: true, force: true });
    for (const [key, value] of before) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  await initDb('sqlite://' + join(dir, 'fixture.db'));
  await settingsStore.initialise();
  const warm = () => settingsStore.current.resources.warm;
  const cache = () => settingsStore.current.resources.cache;
  const scopeMetadata = () =>
    settingsStore.metadata.find(({ key }) => key === scopeKey);

  await t.test(
    'exposes a two-choice scope in the dashboard without enabling warming',
    () => {
      assert.equal(warm().enabled, false);
      assert.equal(warm().scope, 'aliases');
      assert.deepEqual(warm().aliases, []);
      assert.deepEqual(describeSettings()[scopeKey], {
        kind: 'enum',
        options: ['aliases', 'global'],
      });
      assert.equal(scopeMetadata()?.env, scopeEnv);
      assert.equal(scopeMetadata()?.source, 'default');
      assert.equal(scopeMetadata()?.requiresRestart, true);
    }
  );

  await t.test(
    'legacy aliases and empty allowlist keep the previous profile behavior',
    async () => {
      const baseCatalogTtl = cache().catalog.ttl['*'];
      const baseMetaTtl = cache().meta.ttl['*'];
      await settingsStore.set(enabledKey, true);
      await settingsStore.set(profileKey, 'aggressive');
      assert.equal(warm().scope, 'aliases');
      assert.equal(warm().intervalSeconds, 120);
      assert.equal(cache().catalog.ttl['*'], baseCatalogTtl);
      assert.equal(cache().meta.ttl['*'], baseMetaTtl);

      await settingsStore.set(aliasesKey, ['fixture']);
      assert.deepEqual(warm().aliases, ['fixture']);
      assert.equal(warm().intervalSeconds, 90);
      assert.equal(cache().catalog.ttl['*'], 3600);
      assert.equal(cache().meta.ttl['*'], 86400);
    }
  );

  await t.test(
    'global aggressive and maximum apply without aliases',
    async () => {
      await settingsStore.delete(aliasesKey);
      await settingsStore.set(scopeKey, 'global');
      assert.equal(scopeMetadata()?.source, 'database');
      assert.deepEqual(warm().aliases, []);
      assert.equal(warm().intervalSeconds, 90);
      assert.equal(cache().catalog.ttl['*'], 3600);
      assert.equal(cache().meta.ttl['*'], 86400);

      await settingsStore.set(profileKey, 'maximum');
      assert.equal(warm().intervalSeconds, 60);
      assert.equal(cache().catalog.ttl['*'], 10800);
      assert.equal(cache().meta.ttl['*'], 172800);

      await settingsStore.set(enabledKey, false);
      assert.equal(warm().intervalSeconds, 120);
    }
  );

  await t.test(
    'environment takes precedence over stored scope and profile defaults',
    async () => {
      await settingsStore.set(enabledKey, true);
      process.env[scopeEnv] = 'aliases';
      await settingsStore.reload();
      assert.equal(warm().scope, 'aliases');
      assert.equal(warm().intervalSeconds, 120);
      assert.equal(scopeMetadata()?.source, 'environment');
      await assert.rejects(settingsStore.set(scopeKey, 'global'), /overridden/);

      process.env[scopeEnv] = 'global';
      process.env.CATALOG_CACHE_TTL = '540';
      process.env.VENARYO_CACHE_WARM_INTERVAL_SECONDS = '180';
      await settingsStore.reload();
      assert.equal(warm().scope, 'global');
      assert.equal(warm().intervalSeconds, 180);
      assert.equal(cache().catalog.ttl['*'], 540);
      assert.equal(cache().meta.ttl['*'], 172800);
    }
  );

  await t.test(
    'invalid scope is rejected, never promoted to global',
    async () => {
      process.env[scopeEnv] = 'all';
      await assert.rejects(settingsStore.reload(), {
        name: 'ConfigStartupError',
        message: /VENARYO_CACHE_WARM_SCOPE/,
      });
      delete process.env[scopeEnv];
      await assert.rejects(settingsStore.set(scopeKey, 'all'));
      await settingsStore.delete(scopeKey);
      assert.equal(warm().scope, 'aliases');
    }
  );
});
