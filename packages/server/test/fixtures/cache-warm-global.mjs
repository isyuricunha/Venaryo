import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MockAgent, request, setGlobalDispatcher } from 'undici';

const directory = await mkdtemp(join(tmpdir(), 'venaryo-cache-warm-global-'));
Object.assign(process.env, {
  NODE_ENV: 'test',
  SECRET_KEY: randomBytes(32).toString('hex'),
  DATABASE_URI: 'sqlite://' + join(directory, 'fixture.sqlite'),
  DATA_FOLDER: directory,
  BASE_URL: 'http://127.0.0.1:3000',
  REDIS_URI: '',
  ALLOW_PRIVATE_URLS: 'false',
  AIOSTREAMS_AUTH_REQUIRED: 'false',
  VENARYO_CACHE_WARM_ENABLED: 'true',
  VENARYO_CACHE_WARM_SCOPE: 'global',
  VENARYO_CACHE_WARM_PROFILE: 'aggressive',
  VENARYO_CACHE_WARM_MAX_REQUESTS: '3',
  VENARYO_CACHE_WARM_CATALOGS_PER_RUN: '4',
  VENARYO_CACHE_WARM_REQUEST_TIMEOUT_MS: '3500',
  VENARYO_SEARCH_INDEX_MIB: '2',
  JELLYFIN_SEARCH_SUGGESTIONS: 'catalogs',
  CATALOG_CACHE_TTL: '1800',
  META_CACHE_TTL: '3600',
  LOG_LEVEL: 'error',
});
delete process.env.VENARYO_CACHE_WARM_ALIASES;

const origin = 'https://v3-cinemeta.strem.io';
const customOrigin = 'https://private-warm-fixture.invalid';
const disabledOrigin = 'https://disabled-warm-fixture.invalid';
const publicTitle = {
  id: 'tt8600011',
  type: 'movie',
  name: 'Shared Fixture Orchid',
};
const explicitTitle = {
  id: 'tt8600012',
  type: 'movie',
  name: 'Private Fixture Copper',
};
const cachedTitle = {
  id: 'tt8600851',
  type: 'movie',
  name: 'Cached Fixture Slate',
};
const favoriteIds = ['tt8600091', 'tt8600092', 'tt8600093'];
const home = { type: 'movie', id: 'home', name: 'Home' };
const search = {
  type: 'movie',
  id: 'search',
  name: 'Search',
  extra: [{ name: 'search', isRequired: true }],
};
const additionalShelves = Array.from({ length: 6 }, (_, i) => ({
  type: 'movie',
  id: 'more' + i,
  name: 'More ' + i,
}));
const laterShelf = { type: 'movie', id: 'later', name: 'New account only' };
const cachedShelf = { type: 'movie', id: 'cached', name: 'Previously cached' };
const calls = [];
const mock = new MockAgent();
mock.disableNetConnect();
setGlobalDispatcher(mock);
const json = { headers: { 'Content-Type': 'application/json' } };
function addon(base, id, shelves, firstTitle) {
  const pool = mock.get(base);
  function reply(path, data, delay = 0) {
    const rule = pool.intercept({ path, method: 'GET' }).reply((req) => {
      calls.push({ base, path: req.path });
      return {
        statusCode: 200,
        data: typeof data === 'function' ? data(req.path) : data,
        responseOptions: json,
      };
    });
    if (delay) rule.delay(delay);
    rule.persist();
  }
  reply('/manifest.json', {
    id,
    name: 'Cache Warm QA',
    version: '1.0.0',
    types: ['movie'],
    resources: ['catalog', 'meta'],
    idPrefixes: ['tt'],
    catalogs: [home, search, ...shelves],
  });
  reply('/catalog/movie/home.json', { metas: [firstTitle] });
  for (const shelf of shelves)
    reply('/catalog/movie/' + shelf.id + '.json', {
      metas: shelf.id === cachedShelf.id ? [cachedTitle] : [],
    });
  reply(/^\/meta\/movie\/tt\d+\.json$/, (path) => {
    const id = path.split('/').at(-1).replace('.json', '');
    return {
      meta: {
        id,
        type: 'movie',
        name: id === firstTitle.id ? firstTitle.name : 'Fixture ' + id,
      },
    };
  });
  // Intentionally slow, empty live search. A warm preview must come from the
  // index, and when scope differs no provisional result may become visible.
  reply(/^\/catalog\/movie\/search\//, { metas: [] }, 1100);
}
addon(
  origin,
  'com.linvo.cinemeta',
  [...additionalShelves, laterShelf, cachedShelf],
  publicTitle
);
addon(customOrigin, 'fixture.private', [], explicitTitle);
addon(disabledOrigin, 'fixture.disabled', [], explicitTitle);

const core = await import('@aiostreams/core');
const { registerCacheWarmTask, stopCacheWarmTask } =
  await import('../../src/routes/jellyfin/cache-warm.ts');
let app;
const task = 'venaryo-cache-warm';
const freshConfig = (presets = [], catalogModifications = []) => ({
  presets,
  catalogModifications,
  checkOwned: true,
  formatter: { id: 'gdrive' },
  sortCriteria: { global: [] },
  profiles: [{ id: '', name: 'Fixture viewer' }],
});
const publicPreset = {
  type: 'cinemeta',
  instanceId: 'warmcinema',
  enabled: true,
  options: { name: 'Cinemeta', timeout: 3000, resources: ['catalog', 'meta'] },
};
const customPreset = {
  type: 'custom',
  instanceId: 'warmprivate',
  enabled: true,
  options: {
    name: 'Private fixture',
    manifestUrl: customOrigin + '/manifest.json',
    timeout: 3000,
  },
};
const catalogId = (id) =>
  publicPreset.instanceId + core.getSimpleTextHash('').slice(0, 4) + '.' + id;
const disable = (id) => ({ id: catalogId(id), type: 'movie', enabled: false });
const create = async (config, parent) => {
  const password = randomBytes(20).toString('hex');
  const user = await core.UserRepository.createUser(
    parent
      ? {
          ...config,
          parentConfig: { uuid: parent.uuid, password: parent.password },
        }
      : config,
    password,
    undefined,
    parent ? { parentUuid: parent.uuid } : undefined
  );
  return { ...user, password };
};
const favorite = (user, id, profile = '') =>
  core.WatchStateRepository.upsert(
    { uuid: user.uuid, profile },
    { itemKey: 'movie|' + id, kind: 'movie', mediaType: 'movie', baseId: id },
    { favorite: true }
  );
const timestamps = () =>
  core
    .getDb()
    .query(core.sql`SELECT uuid, accessed_at FROM users ORDER BY uuid`);
const clearNative = async () => {
  for (const cache of ['manifest', 'catalog', 'meta'])
    await core.Cache.getInstance(cache).clear();
  calls.length = 0;
};
async function pass() {
  const start = calls.length;
  const status = await core.TaskManager.runNow(task);
  assert.equal(status.ok, true, status.message);
  const slice = calls.slice(start);
  assert.ok(
    slice.length <= 3,
    'combined request cap: ' + JSON.stringify(slice)
  );
  return { slice, message: status.message };
}
const matches = (base, path) =>
  calls.filter((x) => x.base === base && x.path === path).length;

let httpOrigin;
async function jellyfin(user, path, params = new URLSearchParams()) {
  const token = core.mintToken({
    u: user.uuid,
    p: user.encryptedPassword,
    k: '',
    d: 'cache-warm-fixture',
  });
  const response = await request(
    httpOrigin + '/jellyfin/' + path + '?' + params,
    {
      headers: { 'X-Emby-Token': token },
      signal: AbortSignal.timeout(6000),
    }
  );
  assert.equal(response.statusCode, 200);
  return response;
}
async function browseShelf(user, name = 'Home') {
  const views = await (await jellyfin(user, 'UserViews')).body.json();
  const home = views.Items.find(({ Name }) => Name === name);
  assert.ok(home?.Id, 'inherited configuration exposes the warmed home shelf');
  const items = await (
    await jellyfin(
      user,
      'Items',
      new URLSearchParams({
        ParentId: home.Id,
        IncludeItemTypes: 'Movie',
        Limit: '12',
      })
    )
  ).body.json();
  return items.Items.map(({ Name }) => Name);
}
async function previews(user, term) {
  const response = await jellyfin(
    user,
    'Items',
    new URLSearchParams({
      SearchTerm: term,
      IncludeItemTypes: 'Movie',
      Recursive: 'true',
      Limit: '48',
      VenaryoSearchProgress: 'true',
    })
  );
  // The endpoint preserves ordinary JSON when there was no preview.
  if (!String(response.headers['content-type']).includes('ndjson')) {
    assert.match(response.headers['content-type'], /application\/json/);
    assert.deepEqual((await response.body.json()).Items, []);
    return [];
  }
  const frames = (await response.body.text())
    .trim()
    .split('\n')
    .map(JSON.parse);
  const final = frames.at(-1);
  assert.equal(final.type, 'result');
  assert.deepEqual(final.data.Items, []);
  return frames
    .slice(0, -1)
    .flatMap((frame) => frame.data.Items.map((item) => item.Name));
}

try {
  await core.initDb(process.env.DATABASE_URI);
  await core.initialiseConfig();
  assert.equal(core.config.resources.warm.scope, 'global');
  assert.deepEqual(core.config.resources.warm.aliases, []);

  const parent = await create(
    freshConfig(
      [publicPreset],
      [...additionalShelves, laterShelf, cachedShelf].map(({ id }) =>
        disable(id)
      )
    )
  );
  const child = await create(freshConfig(), parent);
  const sibling = await create(
    {
      ...freshConfig(),
      profiles: [
        { id: '', name: 'Another viewer' },
        { id: 'locked', name: 'Locked', lock: '123456' },
      ],
    },
    parent
  );
  const different = await create(
    freshConfig(
      [publicPreset],
      [disable('home'), disable('later'), disable('cached')]
    )
  );
  const privateUser = await create(freshConfig([customPreset]));
  const privateOther = await create(freshConfig([customPreset]));
  const disabled = await create(
    freshConfig([
      {
        ...customPreset,
        options: {
          ...customPreset.options,
          manifestUrl: disabledOrigin + '/manifest.json',
        },
      },
    ])
  );
  await core
    .getDb()
    .exec(
      core.sql`UPDATE users SET legacy_disabled = 1 WHERE uuid = ${disabled.uuid}`
    );
  await favorite(child, favoriteIds[0]);
  await favorite(sibling, favoriteIds[1]);
  await favorite(sibling, favoriteIds[2], 'locked');

  await clearNative();
  const before = await timestamps();
  registerCacheWarmTask();
  for (let i = 0; i < 12; i++) {
    await pass();
    if (
      matches(origin, '/meta/movie/' + publicTitle.id + '.json') &&
      matches(origin, '/catalog/movie/more5.json')
    )
      break;
  }
  assert.deepEqual(
    await timestamps(),
    before,
    'warmer must not touch last access'
  );
  for (const path of [
    '/manifest.json',
    '/catalog/movie/home.json',
    '/meta/movie/' + publicTitle.id + '.json',
  ])
    assert.equal(matches(origin, path), 1, 'shared native key: ' + path);
  assert.equal(
    matches(origin, '/catalog/movie/more5.json'),
    1,
    'cold distinct configuration made progress'
  );
  assert.ok(
    calls.every((x) => x.base === origin),
    'custom addon was not implicitly authorized'
  );
  assert.equal(
    calls.some(({ path }) => favoriteIds.some((id) => path.includes(id))),
    false,
    'no personal favorites or locked profile data requested'
  );

  const { default: httpApp } = await import('../../src/app.ts');
  app = httpApp.listen(0, '127.0.0.1');
  await once(app, 'listening');
  httpOrigin = 'http://127.0.0.1:' + app.address().port;
  mock.enableNetConnect('127.0.0.1:' + app.address().port);
  const newcomers = await create(freshConfig(), parent);
  assert.deepEqual(await browseShelf(child), [publicTitle.name]);
  assert.deepEqual(await browseShelf(newcomers), [publicTitle.name]);
  assert.equal(
    matches(origin, '/catalog/movie/home.json'),
    1,
    'authenticated inherited browsing uses the warmed native cache'
  );
  const viewers = await Promise.all([
    previews(parent, 'Orchid'),
    previews(child, 'Orchid'),
    previews(sibling, 'Orchid'),
    previews(newcomers, 'Orchid'),
    previews(different, 'Orchid'),
  ]);
  for (const items of viewers.slice(0, 4))
    assert.deepEqual(
      items,
      [publicTitle.name],
      'index must be reusable without an explicit alias'
    );
  assert.deepEqual(
    viewers[4],
    [],
    'a configuration with the shelf disabled cannot receive its preview'
  );

  assert.equal(matches(origin, '/catalog/movie/later.json'), 0);
  const late = await create(
    freshConfig(
      [publicPreset],
      [disable('home'), ...additionalShelves.map(({ id }) => disable(id))]
    )
  );
  // An ordinary client may already have populated the native shelf cache.
  // Its rows have no public-warmer provenance. The other shelf is still
  // cold, so its request proves that this configuration actually ran.
  const viewerConfig = await core.UserRepository.getUser(
    late.uuid,
    late.password,
    false
  );
  assert.ok(viewerConfig);
  const foreground = await new core.AIOStreams(
    {
      ...viewerConfig,
      uuid: late.uuid,
      encryptedPassword: late.encryptedPassword,
    },
    { path: 'jellyfin' }
  ).initialise();
  const cached = await foreground.getCatalog(
    'movie',
    catalogId(cachedShelf.id)
  );
  assert.deepEqual(
    cached.data.map(({ name }) => name),
    [cachedTitle.name]
  );
  assert.equal(matches(origin, '/catalog/movie/later.json'), 0);
  const cachedMetaPath = '/meta/movie/' + cachedTitle.id + '.json';
  assert.equal(matches(origin, cachedMetaPath), 0);
  for (let i = 0; i < 12; i++) {
    await pass();
    if (matches(origin, '/catalog/movie/later.json')) break;
  }
  assert.equal(matches(origin, '/catalog/movie/cached.json'), 1);
  assert.equal(
    matches(origin, cachedMetaPath),
    0,
    'an unproven native cache hit must not trigger public metadata requests'
  );
  assert.equal(
    matches(origin, '/catalog/movie/later.json'),
    1,
    'scheduler discovers a distinct account added after startup'
  );

  await core.UserRepository.updateUser(child.uuid, child.password, {
    ...freshConfig(
      [publicPreset],
      [disable('home'), disable('later'), disable('cached')]
    ),
    parentConfig: {
      uuid: parent.uuid,
      mergeStrategies: { presets: 'override', metadata: 'override' },
    },
  });
  assert.deepEqual(
    await previews(child, 'Orchid'),
    [],
    'old shared index must not survive a configuration edit'
  );

  await core.settingsStore.set('api.aliasedConfigurations', {
    privatefixture: {
      uuid: privateUser.uuid,
      password: privateUser.encryptedPassword,
    },
    disabledfixture: {
      uuid: disabled.uuid,
      password: disabled.encryptedPassword,
    },
  });
  await core.settingsStore.set('resources.warm.aliases', [
    'privatefixture',
    'disabledfixture',
  ]);
  assert.deepEqual(core.config.resources.warm.aliases, [
    'privatefixture',
    'disabledfixture',
  ]);
  const privateStart = calls.length;
  for (let i = 0; i < 12; i++) {
    await pass();
    if (matches(customOrigin, '/meta/movie/' + explicitTitle.id + '.json'))
      break;
  }
  assert.equal(matches(customOrigin, '/catalog/movie/home.json'), 1);
  assert.equal(
    matches(customOrigin, '/meta/movie/' + explicitTitle.id + '.json'),
    1
  );
  assert.ok(
    calls.slice(privateStart).some((x) => x.base === customOrigin),
    'explicit operator opt-in remains functional'
  );
  // Also give a disabled alias a turn after warming the valid alias.
  await pass();
  await pass();
  const [allowed, isolated] = await Promise.all([
    previews(privateUser, 'Copper'),
    previews(privateOther, 'Copper'),
  ]);
  assert.deepEqual(
    allowed,
    [],
    'global mode does not index approved private addons'
  );
  assert.deepEqual(
    isolated,
    [],
    'explicit aliases must not publish custom titles to an unrelated account'
  );

  assert.equal(
    calls.some((x) => x.base === disabledOrigin),
    false,
    'disabled configuration stays cold even when its alias is listed'
  );
  assert.equal(
    calls.some(({ path }) => /\/(stream|subtitles)\//.test(path)),
    false
  );
  console.log('global cache warm integration passed');
} finally {
  app?.closeAllConnections();
  app?.close();
  core.TaskManager.stopAll();
  await stopCacheWarmTask();
  await core.DistributedLock.getInstance().close();
  await core.Cache.close();
  await core.closeDb();
  await mock.close();
  await rm(directory, { recursive: true, force: true });
}

process.exit(0);
