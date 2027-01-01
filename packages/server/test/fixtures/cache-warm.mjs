import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const directory = await mkdtemp(join(tmpdir(), 'venaryo-cache-warm-task-'));
Object.assign(process.env, {
  NODE_ENV: 'test',
  SECRET_KEY: randomBytes(32).toString('hex'),
  DATABASE_URI: 'sqlite://' + join(directory, 'fixture.sqlite'),
  DATA_FOLDER: directory,
  BASE_URL: 'http://127.0.0.1:3000',
  REDIS_URI: process.env.TEST_CACHE_WARM_REDIS_URI ?? '',
  ALLOW_PRIVATE_URLS: 'true',
  AIOSTREAMS_AUTH_REQUIRED: 'false',
  VENARYO_CACHE_WARM_ENABLED: 'true',
  JELLYFIN_SEARCH_SUGGESTIONS: 'catalogs',
  VENARYO_CACHE_WARM_ALIASES: 'unavailable,fixture',
  VENARYO_CACHE_WARM_PROFILE: 'aggressive',
  VENARYO_CACHE_WARM_MAX_REQUESTS: '32',
  CATALOG_CACHE_TTL: '1800',
  META_CACHE_TTL: '3600',
  LOG_LEVEL: 'error',
});
const requests = [];
const searchGate = Promise.withResolvers();
const coldGate = Promise.withResolvers();
const exactGate = Promise.withResolvers();
let appServer;
const item = (id) => ({ id, type: 'movie', name: id });
const manifest = {
  id: 'fixture.cache',
  name: 'Fixture',
  version: '1.0.0',
  types: ['movie'],
  resources: ['catalog', 'meta'],
  catalogs: [
    { type: 'movie', id: 'home', name: 'Home' },
    { type: 'movie', id: 'second', name: 'Second' },
    {
      type: 'movie',
      id: 'fast',
      name: 'Fast',
      extra: [{ name: 'search', isRequired: true }],
    },
    {
      type: 'movie',
      id: 'search',
      name: 'Search',
      extra: [{ name: 'search', isRequired: true }],
    },
  ],
};
const server = createServer((req, res) => {
  const path = req.url ?? '';
  requests.push(path);
  res.setHeader('Content-Type', 'application/json');
  if (path === '/manifest.json') res.end(JSON.stringify(manifest));
  else if (path === '/catalog/movie/home.json')
    res.end(JSON.stringify({ metas: [item('tt0000001')] }));
  else if (path === '/catalog/movie/second.json')
    res.end(JSON.stringify({ metas: [item('tt0000002'), item('tt0000001')] }));
  else if (
    path.startsWith('/catalog/movie/fast/') &&
    path.toLowerCase().includes('visita')
  )
    res.end(
      JSON.stringify({ metas: [{ ...item('tt0000101'), name: 'A Visitante' }] })
    );
  else if (
    path.startsWith('/catalog/movie/search/') &&
    path.toLowerCase().includes('visita')
  )
    exactGate.promise.then(() =>
      res.end(
        JSON.stringify({
          metas: [
            {
              ...item('tt3567288'),
              name: 'The Visit',
              aliases: ['A Visita'],
              releaseInfo: '2015',
            },
          ],
        })
      )
    );
  else if (path.startsWith('/catalog/movie/fast/'))
    res.end(
      JSON.stringify({
        metas: path.includes('uncached') ? [item('uncached-fast')] : [],
      })
    );
  else if (
    path.startsWith('/catalog/movie/search/') &&
    path.includes('uncached')
  )
    coldGate.promise.then(() =>
      res.end(
        JSON.stringify({
          metas: [item('uncached-slow'), item('uncached-fast')],
        })
      )
    );
  else if (path.startsWith('/catalog/movie/search/'))
    searchGate.promise.then(() =>
      res.end(JSON.stringify({ metas: [item('tt0000002')] }))
    );
  else if (path.startsWith('/meta/movie/'))
    res.end(
      JSON.stringify({ meta: item(path.split('/').pop().replace('.json', '')) })
    );
  else {
    res.statusCode = 404;
    res.end('{}');
  }
});
const core = await import('@aiostreams/core');
const { registerCacheWarmTask, stopCacheWarmTask } =
  await import('../../src/routes/jellyfin/cache-warm.ts');
try {
  await core.initDb(process.env.DATABASE_URI);
  await core.initialiseConfig();
  await core.Cache.testRedisConnection();
  assert.equal(core.config.resources.warm.intervalSeconds, 90);
  assert.equal(core.config.resources.warm.metadataPerRun, 80);
  assert.equal(core.config.resources.warm.maxRequests, 32);
  assert.equal(core.config.resources.cache.catalog.ttl['*'], 1800);
  assert.equal(core.config.resources.cache.meta.ttl['*'], 3600);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const password = randomBytes(20).toString('hex');
  const parent = await core.UserRepository.createUser(
    {
      presets: [
        {
          type: 'custom',
          instanceId: 'fixtureaddon',
          enabled: true,
          options: {
            name: 'Fixture',
            manifestUrl: origin + '/manifest.json',
            timeout: 3000,
          },
        },
      ],
      catalogModifications: [],
      mergedCatalogs: [
        {
          id: 'aiostreams.merged.fixture',
          name: 'Combined search',
          type: 'movie',
          deduplicationMethods: ['id'],
          catalogIds: ['search', 'fast'].map(
            (id) =>
              'type=movie&id=fixtureaddon' +
              core.getSimpleTextHash('').slice(0, 4) +
              '.' +
              id
          ),
        },
      ],
      checkOwned: true,
      formatter: { id: 'gdrive' },
      sortCriteria: { global: [] },
      profiles: [
        { id: '', name: 'Owner' },
        { id: 'locked', name: 'Locked', lock: '123456' },
      ],
    },
    password
  );
  const { uuid, encryptedPassword } = await core.UserRepository.createUser(
    {
      parentConfig: { uuid: parent.uuid, password },
      presets: [],
      checkOwned: true,
      formatter: { id: 'gdrive' },
      sortCriteria: { global: [] },
      profiles: [
        { id: '', name: 'Owner' },
        { id: 'locked', name: 'Locked', lock: '123456' },
      ],
    },
    password
  );
  await core.settingsStore.set('api.aliasedConfigurations', {
    fixture: { uuid, password: encryptedPassword },
  });
  await core.WatchStateRepository.upsert(
    { uuid, profile: '' },
    {
      itemKey: 'movie|tt0000003',
      kind: 'movie',
      mediaType: 'movie',
      baseId: 'tt0000003',
    },
    { favorite: true }
  );
  await core.WatchStateRepository.upsert(
    { uuid, profile: 'locked' },
    {
      itemKey: 'movie|tt0000004',
      kind: 'movie',
      mediaType: 'movie',
      baseId: 'tt0000004',
    },
    { favorite: true }
  );
  const before = await core
    .getDb()
    .one(core.sql`SELECT accessed_at FROM users WHERE uuid = ${uuid}`);
  for (const name of ['manifest', 'catalog', 'meta'])
    await core.Cache.getInstance(name).clear();
  requests.length = 0;
  registerCacheWarmTask();
  const result = await core.TaskManager.runNow('venaryo-cache-warm');
  assert.equal(result.ok, true, result.message);
  for (const path of [
    '/manifest.json',
    '/catalog/movie/home.json',
    '/catalog/movie/second.json',
    '/meta/movie/tt0000001.json',
    '/meta/movie/tt0000002.json',
    '/meta/movie/tt0000003.json',
  ])
    assert.equal(
      requests.filter((p) => p === path).length,
      1,
      'expected one request for ' + path + '; saw ' + JSON.stringify(requests)
    );
  assert.equal(
    requests.some(
      (p) =>
        p.includes('tt0000004') ||
        p.includes('/search') ||
        p.includes('/stream/')
    ),
    false
  );
  const after = await core
    .getDb()
    .one(core.sql`SELECT accessed_at FROM users WHERE uuid = ${uuid}`);
  assert.deepEqual(after, before);
  const count = requests.length;
  const repeat = await core.TaskManager.runNow('venaryo-cache-warm');
  assert.equal(repeat.ok, true, repeat.message);
  assert.equal(
    requests.length,
    count,
    'second run reuses fresh native entries'
  );
  const { titleIndex, indexBudget, searchIndexScope } =
    await import('../../src/routes/jellyfin/search-index.ts');
  const childScope = core.memoScope(
    { uuid },
    await core.UserRepository.getConfigRevision(uuid)
  );
  const scope = await searchIndexScope(childScope, parent.uuid);
  assert.ok(scope);
  const find = (where) =>
    titleIndex.find(where, 'tt000000', ['fixture'], indexBudget());
  assert.equal((await find(scope)).length, 2);
  assert.deepEqual(await find('other-revision'), []);
  assert.deepEqual(await find(childScope), []);
  assert.deepEqual(
    await find(await searchIndexScope(childScope, parent.uuid, 'changed')),
    []
  );
  assert.equal(titleIndex.stats().indexedTitles, 2);
  // A slow first catalog must not hold back the second or change final ranking.
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const engine = {
    getUserData: () => ({ uuid }),
    getCatalogs: () =>
      ['slow', 'fast'].map((id) => ({
        id,
        type: 'movie',
        name: id,
        extra: [{ name: 'search' }],
      })),
    async getCatalog(type, id) {
      if (id === 'slow') await gate;
      return { data: [item(id)] };
    },
    canGetMeta: () => true,
    titleResourceCoverage: () => new Set(),
  };
  const observed = [];
  const rows = await core.searchCatalogs(
    engine,
    'example',
    48,
    ['movie'],
    undefined,
    {
      preview: async (items) => {
        observed.push(items.map((x) => x.id));
        release();
      },
    }
  );
  assert.deepEqual(observed, [['fast']]);
  assert.deepEqual(
    rows.map((x) => x.id),
    ['slow', 'fast']
  );
  // Two catalogs settle in the same burst. The second update must not wait
  // for a third catalog just because the first preview is still publishing.
  const lastSource = Promise.withResolvers();
  const firstPublished = Promise.withResolvers();
  const burst = {
    ...engine,
    getCatalogs: () =>
      ['first', 'second', 'last'].map((id) => ({
        id,
        type: 'movie',
        extra: [{ name: 'search', isRequired: true }],
      })),
    async getCatalog(type, id) {
      if (id === 'second') await firstPublished.promise;
      if (id === 'last') await lastSource.promise;
      return { data: [item(id)] };
    },
  };
  const previews = [];
  const fallback = setTimeout(() => lastSource.resolve(), 2000);
  const all = await core.searchCatalogs(
    burst,
    'burst',
    48,
    ['movie'],
    undefined,
    {
      preview: async (items) => {
        previews.push(items.map((i) => i.id));
        firstPublished.resolve();
        if (items.length === 2) lastSource.resolve();
      },
    }
  );
  clearTimeout(fallback);
  assert.deepEqual(previews, [['first'], ['first', 'second']]);
  assert.deepEqual(
    all.map((i) => i.id),
    ['first', 'second', 'last']
  );
  const noisy = {
    ...engine,
    getCatalogs: () => [
      {
        type: 'movie',
        id: 'browse',
        name: 'Browse',
        extra: [{ name: 'search' }],
      },
      {
        type: 'movie',
        id: 'translated',
        name: 'Translated',
        extra: [{ name: 'search', isRequired: true }],
      },
    ],
    async getCatalog(type, id, extras) {
      const term = new URLSearchParams(extras).get('search');
      return {
        data:
          id === 'browse'
            ? [
                ...Array.from({ length: 30 }, (_, i) => item('popular' + i)),
                item(term),
              ]
            : [item('translated ' + term)],
      };
    },
  };
  for (const term of ['Avengers', 'Naruto', 'Avengers']) {
    const partials = [];
    const result = await core.searchCatalogs(
      noisy,
      term,
      2,
      ['movie'],
      undefined,
      {
        preview: async (items) => partials.push(...items),
      }
    );
    assert.deepEqual(
      result.map((x) => x.name),
      [term, 'translated ' + term]
    );
    assert.ok(partials.every((x) => x.name.includes(term)));
  }
  const aborted = AbortSignal.abort();
  assert.deepEqual(
    await core.searchCatalogs(engine, 'cancel', 48, ['movie'], undefined, {
      signal: aborted,
    }),
    []
  );
  const { default: app } = await import('../../src/app.ts');
  appServer = app.listen(0, '127.0.0.1');
  await once(appServer, 'listening');
  const token = core.mintToken({
    u: uuid,
    p: encryptedPassword,
    k: '',
    d: 'fixture',
  });
  const url =
    'http://127.0.0.1:' +
    appServer.address().port +
    '/jellyfin/Items?SearchTerm=tt000000&IncludeItemTypes=Movie&Recursive=true&Limit=48';
  const headers = { 'X-Emby-Token': token };
  const response = await fetch(url + '&VenaryoSearchProgress=true', {
    headers,
    signal: AbortSignal.timeout(6000),
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /ndjson/);
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  while (!buffer.includes('\n')) {
    const { done, value } = await reader.read();
    assert.equal(done, false);
    buffer += value;
  }
  const first = JSON.parse(buffer.split('\n')[0]);
  assert.equal(first.type, 'progress');
  assert.equal(first.data.Items.length, 2);
  searchGate.resolve();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += value;
  }
  const last = JSON.parse(buffer.trim().split('\n').at(-1));
  assert.equal(last.type, 'result');
  assert.equal(last.relevanceOrder, true);
  assert.deepEqual(
    last.data.Items.map((i) => i.Name),
    ['tt0000002']
  );
  const plain = await fetch(url, { headers });
  assert.match(plain.headers.get('content-type'), /application\/json/);
  assert.deepEqual(
    (await plain.json()).Items.map((i) => i.Name),
    ['tt0000002']
  );
  // No index hit. A single merged catalog must stream before its first
  // (slower) source settles, without changing the ordinary JSON result.
  const coldUrl = url.replace('tt000000', 'uncached');
  const cold = await fetch(coldUrl + '&VenaryoSearchProgress=true', {
    headers,
    signal: AbortSignal.timeout(6000),
  });
  assert.match(cold.headers.get('content-type'), /ndjson/);
  const stream = cold.body.pipeThrough(new TextDecoderStream()).getReader();
  let body = '';
  while (!body.includes('\n')) {
    const part = await stream.read();
    assert.equal(part.done, false);
    body += part.value;
  }
  const early = JSON.parse(body.split('\n')[0]);
  assert.equal(early.type, 'progress');
  assert.deepEqual(
    early.data.Items.map((i) => i.Name),
    ['uncached-fast']
  );
  coldGate.resolve();
  for (;;) {
    const part = await stream.read();
    if (part.done) break;
    body += part.value;
  }
  const complete = JSON.parse(body.trim().split('\n').at(-1));
  assert.equal(complete.type, 'result');
  const names = complete.data.Items.map((i) => i.Name);
  assert.deepEqual(names, ['uncached-slow', 'uncached-fast']);
  const plainCold = await fetch(coldUrl, { headers });
  assert.deepEqual(
    (await plainCold.json()).Items.map((i) => i.Name),
    names
  );
  // When the movie supplies a localized alias after a weaker preview, the
  // complete stream orders it first; the same rank applies without NDJSON.
  const localizedUrl = url.replace('tt000000', 'A%20visita');
  const localized = await fetch(localizedUrl + '&VenaryoSearchProgress=true', {
    headers,
    signal: AbortSignal.timeout(6000),
  });
  assert.match(localized.headers.get('content-type'), /ndjson/);
  const localizedBody = localized.body
    .pipeThrough(new TextDecoderStream())
    .getReader();
  let frames = '';
  while (!frames.includes('\n')) {
    const part = await localizedBody.read();
    assert.equal(part.done, false);
    frames += part.value;
  }
  const partial = JSON.parse(frames.split('\n')[0]);
  assert.equal(partial.type, 'progress');
  assert.deepEqual(
    partial.data.Items.map((row) => row.Name),
    ['A Visitante']
  );
  exactGate.resolve();
  for (;;) {
    const part = await localizedBody.read();
    if (part.done) break;
    frames += part.value;
  }
  const ranked = JSON.parse(frames.trim().split('\n').at(-1));
  assert.equal(ranked.type, 'result');
  assert.equal(ranked.relevanceOrder, true);
  assert.deepEqual(
    ranked.data.Items.map((row) => row.Name),
    ['The Visit', 'A Visitante']
  );
  const plainRanked = await fetch(localizedUrl.replace('Limit=48', 'Limit=1'), {
    headers,
  });
  const plainRankedBody = await plainRanked.json();
  assert.equal(plainRankedBody.relevanceOrder, undefined);
  assert.deepEqual(
    plainRankedBody.Items.map((row) => row.Name),
    ['The Visit']
  );
  console.log('cache warm integration passed');
} finally {
  coldGate.resolve();
  searchGate.resolve();
  appServer?.closeAllConnections();
  appServer?.close();
  core.TaskManager.stopAll();
  await stopCacheWarmTask();
  server.closeAllConnections();
  if (server.listening) await new Promise((resolve) => server.close(resolve));
  await core.DistributedLock.getInstance().close();
  // Drain the shared Redis buffer before disconnecting the fixture client.
  await core.Cache.getInstance('catalog').flush();
  await core.Cache.close();
  await core.closeDb();
  await rm(directory, { recursive: true, force: true });
}

process.exit(0);
