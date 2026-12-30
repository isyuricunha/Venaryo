import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { getGlobalDispatcher, MockAgent, setGlobalDispatcher } from 'undici';
import {
  cinemaNotice,
  cinemaNotices,
  IdParser,
  settingsStore,
  TMDBLookupHttpError,
} from '../index.js';
import { SettingsRepository } from '../db/repositories/settings.js';
import { TMDBMetadata } from '../metadata/tmdb.js';
import { gzipSync } from 'node:zlib';

before(async (t) => {
  t.mock.method(SettingsRepository, 'getAll', async () => []);
  t.mock.method(SettingsRepository, 'getVersion', async () => 0);
  await settingsStore.initialise();
});

const home = () => [
  { type: 4, release_date: new Date(Date.now() - 86400000).toISOString() },
];
const recent = () => [
  { type: 3, release_date: new Date(Date.now() - 2 * 86400000).toISOString() },
];

test('simultaneous IMDb and TMDB cards share a canonical lookup and cached schedule', async () => {
  let requests = 0;
  let conversions = 0;
  const tmdb = {
    async findTmdbId() {
      conversions++;
      return '98765432';
    },
    async getReleaseDates(id: number) {
      requests++;
      assert.equal(id, 98765432);
      return recent();
    },
  } as TMDBMetadata;
  const [a, b, c] = await Promise.all(
    ['tt9876543210', '98765432', 'tt9876543210'].map((id) =>
      cinemaNotice(tmdb, id)
    )
  );
  assert.ok(a);
  assert.deepEqual([b, c], [a, a]);
  assert.deepEqual(await cinemaNotice(tmdb, 'tt9876543210'), a);
  assert.equal(conversions, 1);
  assert.equal(requests, 1);
});

test('failure is omitted from a partial batch and a later successful retry is not poisoned', async () => {
  let calls = 0;
  const tmdb = {
    async getReleaseDates(id: number) {
      if (id === 98765430) return home();
      if (++calls === 1) throw new Error('offline');
      return recent();
    },
  } as TMDBMetadata;
  const entries = await Promise.all(
    ['98765430', '98765431'].map(async (id) => [
      id,
      await cinemaNotice(tmdb, id),
    ])
  );
  assert.deepEqual(JSON.parse(JSON.stringify(Object.fromEntries(entries))), {
    '98765430': null,
  });
  assert.ok(await cinemaNotice(tmdb, '98765431'));
  assert.equal(calls, 2);
});

test(
  'a saturated provider cannot block warm hits or start unbounded new requests',
  { timeout: 3000 },
  async () => {
    const { promise: gate, resolve: unblock } = Promise.withResolvers<void>();
    const { promise: saturated, resolve: ready } =
      Promise.withResolvers<void>();
    let calls = 0;
    let active = 0;
    let peak = 0;
    const tmdb = {
      async getReleaseDates(id: number) {
        if (id === 94000001) return recent();
        calls++;
        peak = Math.max(peak, ++active);
        if (active === 8) ready();
        await gate;
        active--;
        return home();
      },
    } as TMDBMetadata;
    const warm = await cinemaNotice(tmdb, '94000001');
    assert.ok(warm);
    const batch = Array.from({ length: 16 }, (_, n) =>
      cinemaNotice(tmdb, String(94100000 + n))
    );
    try {
      await saturated;
      const hot = await cinemaNotice(tmdb, '94000001');
      assert.deepEqual(hot, warm);
      assert.equal(await cinemaNotice(tmdb, '94200000'), undefined);
      assert.equal(calls, 8);
      const duplicate = cinemaNotice(tmdb, '94100000');
      unblock();
      assert.equal(await duplicate, null);
      assert.deepEqual(await Promise.all(batch), Array(16).fill(null));
      assert.equal(peak, 8);
      assert.equal(calls, 16);
      assert.equal(await cinemaNotice(tmdb, '94200000'), null);
      assert.equal(calls, 17);
    } finally {
      unblock();
    }
  }
);

test('real TMDB adapter does not cache a mismatched title; a correct response can recover', async (t) => {
  const agent = new MockAgent();
  agent.disableNetConnect();
  const original = getGlobalDispatcher();
  setGlobalDispatcher(agent);
  t.after(async () => {
    setGlobalDispatcher(original);
    await agent.close();
  });
  const scope = agent.get('https://api.themoviedb.org');
  const id = 98765435;
  for (const identity of [id + 1, id]) {
    scope.intercept({ path: '/3/movie/98765435/release_dates' }).reply(200, {
      id: identity,
      results: [{ iso_3166_1: 'BR', release_dates: recent() }],
    });
  }
  const tmdb = new TMDBMetadata({ accessToken: 'fixture-token' });
  assert.equal(await cinemaNotice(tmdb, String(id)), undefined);
  assert.ok(await cinemaNotice(tmdb, String(id)));
  agent.assertNoPendingInterceptors();
});

test('empty IMDb lookup uses a short negative cache but transport errors remain retryable', async () => {
  let missingCalls = 0;
  let errorCalls = 0;
  const tmdb = {
    async findTmdbId(parsed: { value: string }) {
      if (parsed.value === 'tt9876543211') {
        missingCalls++;
        return undefined;
      }
      if (++errorCalls === 1) throw new Error('offline');
      return '98765436';
    },
    async getReleaseDates() {
      return recent();
    },
  } as TMDBMetadata;
  assert.equal(await cinemaNotice(tmdb, 'tt9876543211'), undefined);
  assert.equal(await cinemaNotice(tmdb, 'tt9876543211'), undefined);
  assert.equal(missingCalls, 1);
  assert.equal(await cinemaNotice(tmdb, 'tt9876543212'), undefined);
  assert.ok(await cinemaNotice(tmdb, 'tt9876543212'));
  assert.equal(errorCalls, 2);
});

test('both TMDB lookup endpoints bound decompressed JSON, discard partial responses, and recover', async (t) => {
  const agent = new MockAgent();
  agent.disableNetConnect();
  const previous = getGlobalDispatcher();
  setGlobalDispatcher(agent);
  t.after(async () => {
    setGlobalDispatcher(previous);
    await agent.close();
  });
  const scope = agent.get('https://api.themoviedb.org');
  const id = 98765437;
  const imdb = 'tt9876543213';
  const lookupPath = `/3/find/${imdb}?external_source=imdb_id`;
  const datesPath = `/3/movie/${id}/release_dates`;
  const valid = [
    [lookupPath, { movie_results: [{ id }], tv_results: [] }, 512 * 1024],
    [
      datesPath,
      { id, results: [{ iso_3166_1: 'BR', release_dates: recent() }] },
      1024 * 1024,
    ],
  ] as const;
  for (const [path, body, limit] of valid) {
    const json = JSON.stringify(body);
    // All bytes must be checked before parsing, even a valid JSON prefix.
    // The wire length of this compressed response is small but its decoded
    // body deliberately exceeds the allowed size.
    scope.intercept({ path }).reply(200, gzipSync(json + ' '.repeat(limit)), {
      headers: { 'content-encoding': 'gzip' },
    });
    scope.intercept({ path }).reply(200, json.slice(0, -1));
    scope.intercept({ path }).reply(200, json, {
      headers: { 'content-length': String(limit + 1) },
    });
    scope.intercept({ path }).reply(200, body);
  }
  const tmdb = new TMDBMetadata({ accessToken: 'bounded-lookups-fixture' });
  // Each rejected upstream reply stays inconclusive; neither alias nor
  // schedule may cache it as absence or success.
  for (let attempt = 0; attempt < 6; attempt++) {
    assert.equal(
      await cinemaNotice(tmdb, imdb),
      undefined,
      `Attempt ${attempt}`
    );
  }
  assert.ok(await cinemaNotice(tmdb, imdb));
  agent.assertNoPendingInterceptors();
});

test('TMDB ID lookup preserves real upstream status and Retry-After hints', async (t) => {
  const agent = new MockAgent();
  agent.disableNetConnect();
  const previous = getGlobalDispatcher();
  setGlobalDispatcher(agent);
  t.after(async () => {
    setGlobalDispatcher(previous);
    await agent.close();
  });
  const scope = agent.get('https://api.themoviedb.org');
  const imdb = 'tt9876543214';
  const path = `/3/find/${imdb}?external_source=imdb_id`;
  const lookup = IdParser.parse(imdb, 'movie')!;
  const tmdb = new TMDBMetadata({ accessToken: 'retry-after-fixture' });
  scope
    .intercept({ path })
    .reply(503, 'unavailable', { headers: { 'retry-after': '120' } });
  scope.intercept({ path }).reply(200, { movie_results: [], tv_results: [] });
  const retry = (status: number, retryAfter: string) => (e: unknown) =>
    e instanceof TMDBLookupHttpError &&
    e.status === status &&
    e.retryAfter === retryAfter;
  await assert.rejects(tmdb.findTmdbId(lookup), retry(503, '120'));
  assert.equal(await tmdb.findTmdbId(lookup), undefined);
  const date = new Date(Date.now() + 60000).toUTCString();
  scope
    .intercept({ path })
    .reply(429, 'limited', { headers: { 'retry-after': date } });
  await assert.rejects(tmdb.findTmdbId(lookup), retry(429, date));
  agent.assertNoPendingInterceptors();
});

test('empty or premiere-only results stay omitted and have a short unknown cache', async () => {
  let calls = 0;
  const tmdb = {
    async getReleaseDates() {
      calls++;
      return [];
    },
  } as TMDBMetadata;
  assert.equal(await cinemaNotice(tmdb, '98760001'), undefined);
  assert.deepEqual(await cinemaNotices(tmdb, ['98760001']), {
    status: 200,
    notices: {},
  });
  assert.equal(calls, 1);
});

test('only an entirely unavailable batch gives a service-unavailable response', async () => {
  const tmdb = {
    async getReleaseDates(id: number) {
      if (id === 98760002) throw new Error('offline');
      if (id === 98760003) return home();
      if (id === 98760004) return [];
      return recent();
    },
  } as TMDBMetadata;
  assert.deepEqual(await cinemaNotices(tmdb, ['98760002']), {
    status: 503,
    notices: {},
  });
  assert.deepEqual(await cinemaNotices(null, ['98760002']), {
    status: 503,
    notices: {},
  });
  const mixed = await cinemaNotices(tmdb, [
    '98760002',
    '98760003',
    '98760004',
    '98760005',
  ]);
  assert.equal(mixed.status, 200);
  assert.equal(mixed.notices['98760003'], null);
  assert.ok(mixed.notices['98760005']);
  assert.equal(Object.hasOwn(mixed.notices, '98760004'), false);
  assert.equal(Object.hasOwn(mixed.notices, '98760002'), false);
});

test('a confirmed home release in any territory closes the theatrical warning', async (t) => {
  const agent = new MockAgent();
  agent.disableNetConnect();
  const original = getGlobalDispatcher();
  setGlobalDispatcher(agent);
  t.after(async () => {
    setGlobalDispatcher(original);
    await agent.close();
  });
  const id = 98760006;
  agent
    .get('https://api.themoviedb.org')
    .intercept({ path: '/3/movie/98760006/release_dates' })
    .reply(200, {
      id,
      results: [
        { iso_3166_1: 'BR', release_dates: recent() },
        { iso_3166_1: 'US', release_dates: home() },
      ],
    });
  const tmdb = new TMDBMetadata({ accessToken: 'fictional-fixture' });
  assert.equal(await cinemaNotice(tmdb, String(id)), null);
  agent.assertNoPendingInterceptors();
});

test('eight unknown TMDB IDs do not look like an outage, and the next batch can succeed', async (t) => {
  const agent = new MockAgent();
  agent.disableNetConnect();
  const previous = getGlobalDispatcher();
  setGlobalDispatcher(agent);
  t.after(async () => {
    setGlobalDispatcher(previous);
    await agent.close();
  });
  const scope = agent.get('https://api.themoviedb.org');
  const missing = Array.from({ length: 8 }, (_, i) => String(98761000 + i));
  for (const id of missing) {
    scope.intercept({ path: `/3/movie/${id}/release_dates` }).reply(404, {
      status_code: 34,
      status_message: 'Not found',
    });
  }
  const id = '98761008';
  scope.intercept({ path: `/3/movie/${id}/release_dates` }).reply(200, {
    id: Number(id),
    results: [{ iso_3166_1: 'BR', release_dates: recent() }],
  });
  const tmdb = new TMDBMetadata({ accessToken: 'missing-movie-fixture' });
  assert.deepEqual(await cinemaNotices(tmdb, missing), {
    status: 200,
    notices: {},
  });
  // Individual misses remain omitted and are cached briefly, not as null negatives.
  assert.deepEqual(await cinemaNotices(tmdb, missing), {
    status: 200,
    notices: {},
  });
  const successful = await cinemaNotices(tmdb, [id]);
  assert.equal(successful.status, 200);
  assert.ok(successful.notices[id]);
  agent.assertNoPendingInterceptors();
});

test('IMDb lookup not-found is individual, while quota, service and transport failures remain unavailable', async (t) => {
  const agent = new MockAgent();
  agent.disableNetConnect();
  const previous = getGlobalDispatcher();
  setGlobalDispatcher(agent);
  t.after(async () => {
    setGlobalDispatcher(previous);
    await agent.close();
  });
  const scope = agent.get('https://api.themoviedb.org');
  const imdb = 'tt9876100123';
  scope
    .intercept({ path: `/3/find/${imdb}?external_source=imdb_id` })
    .reply(404, {
      status_code: 34,
      status_message: 'Not found',
    });
  const tmdb = new TMDBMetadata({ accessToken: 'missing-alias-fixture' });
  assert.deepEqual(await cinemaNotices(tmdb, [imdb]), {
    status: 200,
    notices: {},
  });
  assert.deepEqual(await cinemaNotices(tmdb, [imdb]), {
    status: 200,
    notices: {},
  });
  const id = '98761009';
  // A 429 must arm the existing credential-specific HTTP cooldown. Use a
  // separate fixture credential for subsequent service and transport errors.
  const limited = new TMDBMetadata({ accessToken: 'quota-fixture-404' });
  scope.intercept({ path: `/3/movie/${id}/release_dates` }).reply(429, 'quota');
  assert.deepEqual(await cinemaNotices(limited, [id]), {
    status: 503,
    notices: {},
  });
  assert.deepEqual(await cinemaNotices(limited, [id]), {
    status: 503,
    notices: {},
  });
  agent.assertNoPendingInterceptors();
  scope
    .intercept({ path: `/3/movie/${id}/release_dates` })
    .reply(503, 'unavailable');
  assert.deepEqual(await cinemaNotices(tmdb, [id]), {
    status: 503,
    notices: {},
  });
  scope
    .intercept({ path: `/3/movie/${id}/release_dates` })
    .replyWithError(new Error('offline'));
  assert.deepEqual(await cinemaNotices(tmdb, [id]), {
    status: 503,
    notices: {},
  });
  scope.intercept({ path: `/3/movie/${id}/release_dates` }).reply(200, {
    id: Number(id),
    results: [{ iso_3166_1: 'BR', release_dates: recent() }],
  });
  assert.ok((await cinemaNotices(tmdb, [id])).notices[id]);
  agent.assertNoPendingInterceptors();
});
