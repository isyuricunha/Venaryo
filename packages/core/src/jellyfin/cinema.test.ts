import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { getGlobalDispatcher, MockAgent, setGlobalDispatcher } from 'undici';
import { cinemaNotice, settingsStore } from '../index.js';
import { SettingsRepository } from '../db/repositories/settings.js';
import { TMDBMetadata } from '../metadata/tmdb.js';

before(async (t) => {
  t.mock.method(SettingsRepository, 'getAll', async () => []);
  t.mock.method(SettingsRepository, 'getVersion', async () => 0);
  await settingsStore.initialise();
});

const recent = () => [
  { type: 3, release_date: new Date(Date.now() - 2 * 86400000).toISOString() },
];

test('simultaneous IMDb and TMDB cards share a canonical lookup and cached schedule', async () => {
  let requests = 0;
  let conversions = 0;
  const tmdb = {
    async convertToTmdbId() {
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
      if (id === 98765430) return [];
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
        return [];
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
