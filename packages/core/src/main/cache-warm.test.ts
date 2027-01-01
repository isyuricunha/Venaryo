import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import '../index.js';
import { initialiseConfig, config, settingsStore } from '../config/index.js';
import { closeDb, initDb } from '../db/db.js';
import type { Addon, MetaPreview } from '../db/schemas.js';
import { Wrapper } from './wrapper.js';
import { Cache } from '../utils/cache.js';
import { DistributedLock } from '../utils/distributed-lock.js';
import {
  CacheWarmBackoff,
  CacheWarmRun,
  CacheWarmSkipped,
  cacheWarmLead,
  cacheWarmManifestProofLead,
} from './cache-warm.js';

test('bounded request budget, backoff and short TTL lead', async () => {
  const backoff = new CacheWarmBackoff();
  backoff.failed('a', 1000);
  assert.equal(backoff.available('a', 1001), false);
  assert.equal(backoff.available('b', 1001), true);
  assert.equal(backoff.available('a', 121000), true);
  backoff.succeeded('a');
  assert.equal(backoff.available('a', 1001), true);
  const run = new CacheWarmRun(2, 5000, 300, 500, backoff);
  assert.equal(run.take('a'), true);
  assert.equal(run.take('b'), true);
  assert.equal(run.take('b'), false);
  assert.equal(run.done, true);
  assert.equal(cacheWarmLead(40, 300), 10);
  assert.equal(cacheWarmManifestProofLead(40), 50);
  assert.equal(cacheWarmManifestProofLead(21600), 21900);
  assert.equal(cacheWarmManifestProofLead(1), 1);
  const denied = new CacheWarmRun(
    2,
    5000,
    300,
    500,
    backoff,
    undefined,
    async () => false
  );
  assert.equal(await denied.authorized(), false);
});

test('native cache warming shares foreground entries, refreshes by TTL, retains data on failure, and respects cancellation', async (t) => {
  process.env.ALLOW_PRIVATE_URLS = 'true';
  process.env.CATALOG_CACHE_TTL = '*:40,localhost:-1';
  process.env.META_CACHE_TTL = '40';
  process.env.MANIFEST_CACHE_TTL = '40';
  const temp = await mkdtemp(join(tmpdir(), 'venaryo-cache-warm-'));
  const requests: string[] = [];
  let generation = 'one';
  let mode = 'ok';
  let notifyPolicyRequest: (() => void) | undefined;
  let releasePolicyRequest: (() => void) | undefined;
  const item = (id = 'tt0000001') => ({ id, name: generation, type: 'movie' });
  const server = createServer((req, res) => {
    const path = req.url ?? '';
    requests.push(path);
    res.setHeader('Content-Type', 'application/json');
    if (mode === 'fail') {
      res.statusCode = 503;
      res.end('{}');
      return;
    }
    if (mode === 'policy') {
      releasePolicyRequest = () =>
        res.end(JSON.stringify({ meta: item('tt0000010') }));
      notifyPolicyRequest?.();
      return;
    }
    if (mode === 'slow') {
      const timer = setTimeout(() => res.end('{}'), 3000);
      res.on('close', () => clearTimeout(timer));
      return;
    }
    if (path === '/redirect/manifest.json') {
      res.writeHead(302, { Location: '/manifest.json' });
      res.end('{}');
      return;
    }
    if (path === '/manifest.json' || path === '/proof/manifest.json') {
      res.end(
        JSON.stringify({
          id: 'fixture.warm',
          name: 'Fixture',
          version: '1.0.0',
          types: ['movie'],
          resources: ['catalog', 'meta'],
          catalogs: [{ type: 'movie', id: 'top', name: 'Top' }],
        })
      );
    } else if (path.startsWith('/catalog/')) {
      res.end(JSON.stringify({ metas: mode === 'empty' ? [] : [item()] }));
    } else if (path.startsWith('/meta/')) {
      res.end(
        JSON.stringify({
          meta: item(path.split('/').pop()!.replace('.json', '')),
        })
      );
    } else {
      res.statusCode = 404;
      res.end('{}');
    }
  });
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
    await DistributedLock.getInstance().close();
    await Cache.close();
    await closeDb();
    await rm(temp, { recursive: true, force: true });
  });
  await initDb('sqlite://' + join(temp, 'fixture.sqlite'));
  await initialiseConfig();
  await Cache.testRedisConnection();
  assert.equal(config.resources.cache.catalog.ttl['*'], 40);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  const addon: Addon = {
    instanceId: 'fixture',
    preset: { type: 'custom', id: 'fixture', options: {} },
    manifestUrl: base + '/manifest.json',
    name: 'Fixture',
    enabled: true,
    timeout: 2000,
  };
  const wrapper = new Wrapper(addon);
  const cache = Cache.getInstance<string, MetaPreview[]>('catalog');
  const key = base + '/catalog/movie/top.json';
  const run = (
    backoff = new CacheWarmBackoff(),
    timeout = 1500,
    count = 20,
    authorize?: () => Promise<boolean>,
    signal?: AbortSignal
  ) => new CacheWarmRun(count, 10000, 10, timeout, backoff, signal, authorize);
  const first = run();
  await wrapper.getManifest({ warm: first });
  await wrapper.getCatalog('movie', 'top', undefined, first);
  await wrapper.warmMeta('movie', 'tt0000001', first);
  assert.equal(first.stats.requested, 3);
  assert.equal(first.stats.refreshed, 3);
  assert.equal((await wrapper.getCatalog('movie', 'top'))[0]?.name, 'one');
  assert.equal((await wrapper.getMeta('movie', 'tt0000001')).name, 'one');
  await wrapper.getManifest();
  assert.equal(requests.length, 3, 'foreground requests reuse the warmed keys');
  const fresh = run();
  generation = 'two';
  await wrapper.getCatalog('movie', 'top', undefined, fresh);
  assert.equal(fresh.stats.requested, 0);
  assert.equal(fresh.stats.reused, 1);
  await cache.set(
    key,
    [{ id: 'tt0000001', name: 'old', type: 'movie' }],
    8,
    true
  );
  const refresh = run();
  assert.equal(
    (await wrapper.getCatalog('movie', 'top', undefined, refresh))[0]?.name,
    'two'
  );
  assert.equal(refresh.stats.refreshed, 1);
  assert.ok((await cache.getTTL(key)) > 20);
  await cache.set(
    key,
    [{ id: 'tt0000001', name: 'old', type: 'movie' }],
    8,
    true
  );
  mode = 'fail';
  const backoff = new CacheWarmBackoff();
  const failed = run(backoff);
  assert.equal(
    (await wrapper.getCatalog('movie', 'top', undefined, failed))[0]?.name,
    'old'
  );
  assert.equal(failed.stats.failed, 1);
  const count = requests.length;
  await wrapper.getCatalog('movie', 'top', undefined, run(backoff));
  assert.equal(requests.length, count, 'failed origin cools down');
  mode = 'empty';
  const empty = run();
  assert.equal(
    (await wrapper.getCatalog('movie', 'top', undefined, empty))[0]?.name,
    'old'
  );
  assert.equal(empty.stats.failed, 1);
  mode = 'ok';
  const disabled = new Wrapper({
    ...addon,
    manifestUrl: addon.manifestUrl.replace('127.0.0.1', 'localhost'),
  });
  const before = requests.length;
  await assert.rejects(
    disabled.getCatalog('movie', 'top', undefined, run()),
    CacheWarmSkipped
  );
  await assert.rejects(
    wrapper.warmMeta(
      'movie',
      'tt0000002',
      run(undefined, 1500, 20, async () => false)
    ),
    CacheWarmSkipped
  );
  assert.equal(requests.length, before);
  let checks = 0;
  await assert.rejects(
    wrapper.warmMeta(
      'movie',
      'tt0000006',
      run(undefined, 1500, 20, async () => ++checks === 1)
    ),
    CacheWarmSkipped
  );
  assert.equal(
    await Cache.getInstance('meta').getTTL(base + '/meta/movie/tt0000006.json'),
    0
  );
  const limited = run(undefined, 1500, 1);
  await wrapper.warmMeta('movie', 'tt0000003', limited);
  await assert.rejects(
    wrapper.warmMeta('movie', 'tt0000004', limited),
    CacheWarmSkipped
  );
  assert.equal(limited.stats.requested, 1);
  const automatic = (
    fence = () => true,
    lane: 'public' | 'approved' = 'public'
  ) =>
    new CacheWarmRun(
      20,
      10000,
      300,
      2500,
      new CacheWarmBackoff(),
      undefined,
      undefined,
      lane,
      fence
    );
  const manifestCache = Cache.getInstance<string, object>('manifest');
  const beforeUnknownManifest = requests.length;
  await assert.rejects(
    wrapper.getManifest({ warm: automatic() }),
    CacheWarmSkipped
  );
  assert.equal(
    requests.length,
    beforeUnknownManifest,
    'unproved historical manifest not adopted'
  );
  // A foreground refresh wins before the next scheduled pass. It does
  // not establish shared proof and the public lane must not force a fresh
  // entry back to the upstream.
  const proofKey = base + '/proof/manifest.json';
  const proofWrapper = new Wrapper({ ...addon, manifestUrl: proofKey });
  const foregroundManifest = await proofWrapper.getManifest();
  const afterForegroundRefresh = requests.length;
  assert.equal(afterForegroundRefresh, beforeUnknownManifest + 1);
  await assert.rejects(
    proofWrapper.getManifest({ warm: automatic() }),
    CacheWarmSkipped
  );
  assert.equal(requests.length, afterForegroundRefresh);
  // Model elapsed time without sleeps. Inside the bounded early-proof
  // window (40 + 10s), foreground reads still reuse the existing entry but
  // public warming can establish proof before ordinary staleness.
  await manifestCache.set(proofKey, foregroundManifest, 47, true);
  assert.equal((await proofWrapper.getManifest()).id, 'fixture.warm');
  assert.equal(
    (await proofWrapper.getManifest({ warm: run() })).id,
    'fixture.warm'
  );
  assert.equal(requests.length, afterForegroundRefresh);
  const proven = automatic();
  const publicManifest = await proofWrapper.getManifest({ warm: proven });
  assert.equal(publicManifest.id, 'fixture.warm');
  assert.ok(proven.lastVerifiedWriteExpiresAt! > Date.now());
  assert.ok(
    proven.lastVerifiedWriteExpiresAt! <=
      Date.now() + (await manifestCache.getTTL(proofKey)) * 1000
  );
  const afterProof = requests.length;
  assert.equal(afterProof, afterForegroundRefresh + 1);
  assert.equal((await proofWrapper.getManifest()).id, 'fixture.warm');
  await proofWrapper.getManifest({ warm: automatic() });
  assert.equal(requests.length, afterProof);
  // Once established, use the ordinary staleness rule even while inside
  // the early-proof window; no repeated refresh simply for being public.
  await manifestCache.set(proofKey, publicManifest, 47, true);
  await proofWrapper.getManifest({ warm: automatic() });
  assert.equal(requests.length, afterProof);
  await manifestCache.set(
    proofKey,
    { ...publicManifest, id: 'fixture.unproved' },
    60,
    true
  );
  await assert.rejects(
    proofWrapper.getManifest({ warm: automatic() }),
    CacheWarmSkipped
  );
  assert.equal(requests.length, afterProof);

  const currentSnapshot = settingsStore.current;
  const stable = automatic(() => settingsStore.current === currentSnapshot);
  // A→B→A must never revive a running task.
  await settingsStore.set('http.requestUrlMappings', {
    [base]: 'https://fixture-change.invalid',
  });
  await settingsStore.delete('http.requestUrlMappings');
  assert.equal(stable.done, true);
  await assert.rejects(
    wrapper.warmMeta('movie', 'tt0000018', stable),
    CacheWarmSkipped
  );
  assert.equal(requests.length, afterProof);

  // Actual dispatch policy rejects an override and avoids attempting the target.
  await settingsStore.set('http.hostnameUserAgentOverrides', {
    '127.0.0.1': 'fixture-agent',
  });
  await assert.rejects(
    wrapper.warmMeta('movie', 'tt0000019', automatic()),
    /policy changed/
  );
  assert.equal(requests.length, afterProof);
  await settingsStore.delete('http.hostnameUserAgentOverrides');

  // A new public pass under already mutated policy is rejected at actual
  // dispatch too; it cannot accidentally use a rewritten origin or proxy.
  await settingsStore.set('http.requestUrlMappings', {
    [base]: 'https://metadata-test.invalid',
  });
  await assert.rejects(
    wrapper.warmMeta('movie', 'tt0000020', automatic()),
    /policy changed/
  );
  await settingsStore.delete('http.requestUrlMappings');
  await settingsStore.set('http.addonProxy', ['http://127.0.0.1:9']);
  await assert.rejects(
    wrapper.warmMeta('movie', 'tt0000021', automatic()),
    /policy changed/
  );
  await settingsStore.delete('http.addonProxy');
  assert.equal(requests.length, afterProof);

  // A request started with a valid policy cannot persist data after an
  // intervening settings change, even if values are restored before it ends.
  for (const lane of ['public', 'approved'] as const) {
    const current = settingsStore.current;
    const fenced = automatic(() => settingsStore.current === current, lane);
    const requested = new Promise<void>((resolve) => {
      notifyPolicyRequest = resolve;
    });
    mode = 'policy';
    const pending = wrapper.warmMeta('movie', 'tt0000010', fenced);
    await requested;
    await settingsStore.set('http.hostnameUserAgentOverrides', {
      '*': 'fixture-interim',
    });
    await settingsStore.delete('http.hostnameUserAgentOverrides');
    releasePolicyRequest!();
    await assert.rejects(pending, /policy changed/);
    assert.equal(
      await Cache.getInstance('meta').getTTL(
        base + '/meta/movie/tt0000010.json'
      ),
      0
    );
  }
  mode = 'ok';
  const redirecting = new Wrapper({
    ...addon,
    manifestUrl: base + '/redirect/manifest.json',
  });
  const redirectedAt = requests.length;
  for (const lane of ['public', 'approved'] as const) {
    const global = new CacheWarmRun(
      3,
      5000,
      10,
      1500,
      new CacheWarmBackoff(),
      undefined,
      undefined,
      lane
    );
    await assert.rejects(
      redirecting.getManifest({ warm: global }),
      /cache warm manifest failed/
    );
    assert.equal(global.stats.requested, 1);
  }
  assert.deepEqual(requests.slice(redirectedAt), [
    '/redirect/manifest.json',
    '/redirect/manifest.json',
  ]);
  // Legacy reads retain supported redirect behavior.
  assert.equal(
    (await redirecting.getManifest({ warm: run() })).id,
    'fixture.warm'
  );
  assert.deepEqual(requests.slice(redirectedAt + 2), [
    '/redirect/manifest.json',
    '/manifest.json',
  ]);
  mode = 'slow';
  const controller = new AbortController();
  const slow = run(undefined, 1000, 20, undefined, controller.signal);
  const started = Date.now();
  const pending = wrapper.warmMeta('movie', 'tt0000005', slow);
  setTimeout(() => controller.abort(), 150);
  await assert.rejects(pending);
  assert.ok(Date.now() - started < 2000);
  assert.equal(
    requests.some((p) => p.startsWith('/stream/')),
    false
  );
});
