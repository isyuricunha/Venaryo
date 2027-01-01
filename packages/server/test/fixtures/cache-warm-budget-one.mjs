import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MockAgent, setGlobalDispatcher } from 'undici';

const directory = await mkdtemp(join(tmpdir(), 'venaryo-cache-warm-one-'));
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
  VENARYO_CACHE_WARM_PROFILE: 'normal',
  VENARYO_CACHE_WARM_MAX_REQUESTS: '1',
  VENARYO_CACHE_WARM_CATALOGS_PER_RUN: '1',
  VENARYO_CACHE_WARM_TITLES_PER_CATALOG: '1',
  JELLYFIN_SEARCH_SUGGESTIONS: 'catalogs',
  LOG_LEVEL: 'error',
});
delete process.env.VENARYO_CACHE_WARM_ALIASES;

const calls = [];
const mock = new MockAgent();
mock.disableNetConnect();
setGlobalDispatcher(mock);
const pool = mock.get('https://v3-cinemeta.strem.io');
const item = {
  type: 'movie',
  id: 'tt8600101',
  name: 'Public Budget Fixture',
};
const reply = (path, data) =>
  pool
    .intercept({ path, method: 'GET' })
    .reply((req) => {
      calls.push(req.path);
      return {
        statusCode: 200,
        data,
        responseOptions: { headers: { 'Content-Type': 'application/json' } },
      };
    })
    .persist();

reply('/manifest.json', {
  id: 'com.linvo.cinemeta',
  name: 'Budget Fixture',
  version: '1.0.0',
  types: ['movie'],
  resources: ['catalog', 'meta'],
  idPrefixes: ['tt'],
  catalogs: [{ type: 'movie', id: 'home', name: 'Home' }],
});
reply('/catalog/movie/home.json', { metas: [item] });
reply('/meta/movie/' + item.id + '.json', { meta: item });

const core = await import('@aiostreams/core');
const { registerCacheWarmTask, stopCacheWarmTask } =
  await import('../../src/routes/jellyfin/cache-warm.ts');
try {
  await core.initDb(process.env.DATABASE_URI);
  await core.initialiseConfig();
  await core.UserRepository.createUser(
    {
      presets: [
        {
          type: 'cinemeta',
          instanceId: 'fixturebudget',
          enabled: true,
          options: {
            name: 'Cinemeta',
            timeout: 3000,
            resources: ['catalog', 'meta'],
          },
        },
      ],
      checkOwned: true,
      formatter: { id: 'gdrive' },
      sortCriteria: { global: [] },
    },
    randomBytes(20).toString('hex')
  );
  for (const cache of ['manifest', 'catalog', 'meta'])
    await core.Cache.getInstance(cache).clear();
  calls.length = 0;

  registerCacheWarmTask();
  const pass = async () => {
    const before = calls.length;
    const status = await core.TaskManager.runNow('venaryo-cache-warm');
    assert.equal(status.ok, true, status.message);
    const observed = calls.slice(before);
    assert.ok(observed.length <= 1, JSON.stringify(observed));
    return observed;
  };
  assert.deepEqual(await pass(), ['/manifest.json']);
  assert.deepEqual(await pass(), ['/catalog/movie/home.json']);
  // The third pass gets its candidate from verified continuation work, not
  // from the still-fresh native catalog under the one-request budget.
  assert.deepEqual(await pass(), ['/meta/movie/' + item.id + '.json']);
  assert.deepEqual(await pass(), []);
  assert.ok(
    await core.Cache.getInstance('meta').getTTL(
      'https://v3-cinemeta.strem.io/meta/movie/' + item.id + '.json'
    )
  );
  console.log('one-request public warming integration passed');
} finally {
  core.TaskManager.stopAll();
  await stopCacheWarmTask();
  await core.DistributedLock.getInstance().close();
  await core.Cache.close();
  await core.closeDb();
  await mock.close();
  await rm(directory, { recursive: true, force: true });
}
process.exit(0);
