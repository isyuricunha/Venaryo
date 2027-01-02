// From packages/server: node --import tsx --test --test-force-exit test/catalog-episode-identities.mjs
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { once } from 'node:events';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import express from 'express';

// Public catalog metadata only. Each opaque descriptor is generated locally
// and contains no source address, credentials, or provider transport fields.
const seasons = [
  [
    'Tantei wa Mou, Shindeiru. Season 2',
    2026,
    'TV',
    52480,
    'tt13884052',
    117061,
    2,
    [
      [2, 9, 1],
      [2, 10, 1],
      [2, 13, 0],
    ],
  ],
  [
    "Demons' Crest",
    2026,
    'ONA',
    63045,
    'tt41054228',
    328010,
    1,
    [
      [1, 9, 0],
      [1, 9, 1],
      [1, 10, 0],
      [1, 10, 1],
    ],
  ],
  [
    'Disney Twisted-Wonderland The Animation: Episode of Savanaclaw',
    2026,
    'ONA',
    60348,
    'tt28306749',
    null,
    2,
    [
      [1, 1, 1],
      [1, 2, 0],
      [1, 2, 1],
    ],
  ],
  [
    'Dragon Ball Super: Beerus',
    2026,
    'TV',
    63367,
    'tt39395275',
    312359,
    1,
    [
      [1, 7, 1],
      [1, 8, 1],
      [1, 12, 0],
    ],
  ],
  [
    'Disney Twisted-Wonderland The Animation: Episode of Heartslabyul',
    2025,
    'ONA',
    50139,
    'tt28306749',
    null,
    1,
    [[1, 2, 1]],
  ],
];
const records = seasons.map(
  ([title, year, type, malId, imdbId, tmdbId, season], i) => ({
    rid: i + 1,
    title,
    synonyms: [],
    type,
    animeSeason: { season: 'FALL', year },
    ids: { malId, imdbId, ...(tmdbId && { themoviedbId: tmdbId }) },
    imdb: { id: imdbId, fromSeason: season, fromEpisode: 1 },
    ...(tmdbId && { tmdb: { seasonNumber: season, fromEpisode: 1 } }),
  })
);
function preview(name, year, s, e, d) {
  const data = { v: 1, t: name, s, e, d };
  const id =
    'zeusanime2:' + deflateRawSync(JSON.stringify(data)).toString('base64url');
  return { type: 'series', name, id, releaseInfo: year };
}
// Same normalized label and year are not evidence that two siblings are the same show.
const homonym = 'Unrelated fixture works with the same title';
for (const [i, imdbId] of ['tt9000011', 'tt9000012'].entries()) {
  records.push({
    rid: 20 + i,
    title: homonym,
    synonyms: [],
    type: 'TV',
    animeSeason: { season: 'FALL', year: 2026 },
    ids: { malId: 999001 + i, imdbId },
    imdb: { id: imdbId, fromSeason: 1, fromEpisode: 1 },
  });
}
const groups = seasons.map(([title, year, , , , , , eps], i) =>
  eps.map(([s, e, d]) => {
    const card = preview(title, year, s, e, d);
    const video = {
      id: 'fixture-' + [i, s, e, d].join('-'),
      title: 'Episode ' + e,
      season: s,
      episode: e,
    };
    return { card, video, season: seasons[i][6], ep: e };
  })
);
const available = new Map(groups.flat().map((x) => [x.card.id, x]));
const largeTitle = 'A long-running fixture series';
records.push({
  rid: 30,
  title: largeTitle,
  synonyms: [],
  type: 'TV',
  animeSeason: { season: 'FALL', year: 2026 },
  ids: { malId: 999030, imdbId: 'tt9000030' },
  imdb: { id: 'tt9000030', fromSeason: 1, fromEpisode: 1 },
});
const releases = Array.from({ length: 37 }, (_, i) => i + 1).flatMap((ep) =>
  [0, 1].map((dub) => {
    const card = preview(largeTitle, 2026, 1, ep, dub);
    const video = { id: 'large-' + ep + '-' + dub, season: 1, episode: ep };
    available.set(card.id, { card, video });
    return card;
  })
);
const largeReleaseIds = new Set(releases.map((card) => card.id));
const metadataReads = { total: 0, active: 0, peak: 0 };
const shangriImdb = 'tt28776190';
const shangri = {
  id: 'tmdb:205050',
  type: 'series',
  name: 'Shangri-La Frontier',
  videos: [
    ...Array.from({ length: 50 }, (_, i) => ({
      id: 'shangri-s1-' + (i + 1),
      season: 1,
      episode: i + 1,
    })),
    { id: 'shangri-s3-1', season: 3, episode: 1 },
  ],
};
const oshiImdb = 'tt21030032';
const oshi = {
  id: 'tmdb:203737',
  type: 'series',
  name: '[Oshi no Ko]',
  videos: Array.from({ length: 35 }, (_, i) => ({
    id: 'oshi-s1-' + (i + 1),
    season: 1,
    episode: i + 1,
  })),
};
for (const [rid, title, imdb, tmdb, tvdb, season, start] of [
  [41, shangri.name, shangriImdb, 205050, 421855, 1, 1],
  [42, shangri.name + ' 2nd Season', shangriImdb, 205050, 421855, 2, 26],
  [43, shangri.name + ' 3rd Season', shangriImdb, null, null, 3, null],
  [44, oshi.name, oshiImdb, 203737, 421069, 1, 1],
  [45, oshi.name + ' 2nd Season', oshiImdb, 203737, 421069, 2, 12],
  [46, oshi.name + ' 3rd Season', oshiImdb, 203737, 421069, 3, 25],
]) {
  records.push({
    rid,
    title,
    type: 'TV',
    ids: { imdbId: imdb, ...(tmdb && { themoviedbId: tmdb, thetvdbId: tvdb }) },
    imdb: { id: imdb, fromSeason: season, fromEpisode: 1 },
    ...(tmdb && {
      tmdb: { seasonNumber: 1, fromEpisode: start },
      tvdb: { seasonNumber: season },
    }),
  });
}
const movie = {
  id: 'tt9000050',
  type: 'movie',
  name: largeTitle,
  releaseInfo: 2026,
};
const movieAlias = { ...movie, id: 'tmdb:9000050', ids: { imdb: movie.id } };
const remake = { ...movie, id: 'tt9000051', releaseInfo: 1990 };
const collection = {
  id: 'fixture:films-and-series',
  type: 'movie',
  name: 'Fixture collection',
  collection: {
    items: [movie, remake, releases[0]],
    sources: [
      { type: 'movie', catalogId: 'collection-films' },
      { type: 'series', catalogId: 'many-releases' },
    ],
  },
};
const feeds = new Map([
  [
    'recent',
    groups
      .slice(0, 4)
      .flat()
      .map((x) => x.card),
  ],
  ['earlier', groups[4].map((x) => x.card)],
  ['single-member', [groups[1][2].card]],
  ['no-trustworthy-member', groups[1].slice(0, 2).map((x) => x.card)],
  ['many-releases', releases],
  ['collection-films', [movieAlias, movie, remake]],
]);
const catalogs = [...feeds.keys()].map((id) => ({
  type: id === 'collection-films' ? 'movie' : 'series',
  id,
  name: id,
  extra: [{ name: 'skip' }],
}));
const uuid = randomUUID();
const configRevision = 'synthetic-identity-revision';
const userData = { uuid };
const engine = {
  getUserData: () => userData,
  canGetMeta: () => true,
  findAddonCatalog: (_type, id) => catalogs.find((c) => c.id === id),
  getCatalogs: () => catalogs,
  getCatalog: async (_type, id, extras) => {
    const start = Number(new URLSearchParams(extras).get('skip') || 0);
    return { data: (feeds.get(id) ?? []).slice(start, start + 16) };
  },
  getMeta: async (_type, id) => {
    if (id === collection.id) return { data: collection };
    if (id === shangriImdb || id === shangri.id) return { data: shangri };
    if (id === oshiImdb || id === oshi.id) return { data: oshi };
    const row = available.get(id);
    if (largeReleaseIds.has(id)) {
      metadataReads.total++;
      metadataReads.active++;
      metadataReads.peak = Math.max(metadataReads.peak, metadataReads.active);
      await new Promise((resolve) => setImmediate(resolve));
      metadataReads.active--;
    }
    return { data: row ? { ...row.card, videos: [row.video] } : null };
  },
};
// The same configured provider in a different fixture scope returns malformed
// detail responses. Neither enumeration nor version targets may adopt them.
const contaminated = {
  ...engine,
  getMeta: async (type, id) => {
    const result = await engine.getMeta(type, id);
    if (!result.data) return result;
    if (groups[1].slice(0, 2).some((row) => id === row.card.id))
      return { data: { ...result.data, id: 'not-the-requested-member' } };
    if (id === groups[1][2].card.id)
      return {
        data: {
          ...result.data,
          videos: [
            ...result.data.videos,
            {
              id: 'not-in-this-episode',
              title: 'Other episode',
              season: 1,
              episode: 99,
            },
          ],
        },
      };
    if (id === groups[0][0].card.id)
      return { data: { ...result.data, id: groups[0][2].card.id } };
    if (id !== groups[0][1].card.id) return result;
    return {
      data: {
        ...result.data,
        videos: [
          ...result.data.videos,
          {
            id: 'wrong-episode',
            title: 'Other episode',
            season: 2,
            episode: 99,
          },
          { id: 'no-coordinate', title: 'Unnumbered entry' },
        ],
      },
    };
  },
};
const context = (profile) => ({
  uuid,
  profile: { id: profile },
  userId: profile,
  watch: { uuid, profile },
  serverId: 'fixture',
  client: { name: 'Kodi fixture' },
  userData,
  build: {
    uuid,
    userId: profile,
    serverId: 'fixture',
    listVersions: false,
    markUnaired: true,
  },
  scope: () => configRevision,
  engine: async () =>
    profile.startsWith('malformed-') ? contaminated : engine,
  metas: new Map(),
  leafEvidence: async () => ({
    decided: new Set(['series']),
    leaves: new Set(),
  }),
});
let core, getMeta, catalogStateAliases, playTargets, origin, server, temp;
async function request(path, profile = 'viewer-a') {
  const response = await fetch(origin + path, {
    headers: { 'x-fixture-viewer': profile },
  });
  assert.equal(response.status, 200);
  return response.json();
}
const shelf = (id = 'recent', start = 0, limit = 100, profile) =>
  request(
    '/jellyfin/Items?' +
      new URLSearchParams({
        ParentId: core.viewId('series', id),
        IncludeItemTypes: 'Series',
        StartIndex: String(start),
        Limit: String(limit),
        EnableTotalRecordCount: 'true',
      }),
    profile
  );

describe('one catalog card per proven work, with provider episode versions intact', () => {
  before(
    async () => {
      temp = await mkdtemp(join(tmpdir(), 'venaryo-catalog-replay-'));
      process.env.NODE_ENV = 'test';
      process.env.BASE_URL = 'http://localhost:3000';
      process.env.SECRET_KEY = randomBytes(32).toString('hex');
      process.env.DATA_FOLDER = temp;
      process.env.LOG_LEVEL = 'error';
      const nativeFetch = globalThis.fetch.bind(globalThis);
      globalThis.fetch = (input, options) => {
        if (
          !origin ||
          new URL(typeof input === 'string' ? input : (input.url ?? input))
            .origin !== origin
        )
          throw new Error('Unexpected non-fixture request');
        return nativeFetch(input, options);
      };
      core = await import('@aiostreams/core');
      const { AnimeRepository } =
        await import('../../core/dist/db/repositories/anime.js');
      ({ getMeta, catalogStateAliases } =
        await import('../src/routes/jellyfin/resolve.ts'));
      ({ catalogPlayTargets: playTargets } =
        await import('../src/routes/jellyfin/catalog-work-meta.ts'));
      const { default: library } =
        await import('../src/routes/jellyfin/library.ts');
      const db = await core.initDb('sqlite://' + join(temp, 'fixture.db'));
      await core.initialiseConfig();
      await db.exec(
        "INSERT INTO users(uuid,password_hash,config,config_salt) VALUES (?, 'fixture','{}','fixture')",
        [uuid]
      );
      await AnimeRepository.publish({
        records,
        fingerprint: 'offline-qa',
        sources: ['fixture'],
        allSources: ['fixture'],
      });
      const app = express();
      // Only identity establishment and the metadata provider are fakes.
      // Everything after req.jf is the real route, DB, and serialization.
      app.use((req, _res, next) => {
        const profile = req.get('x-fixture-viewer');
        if (
          [
            'viewer-a',
            'viewer-b',
            'malformed-provider',
            'malformed-single',
            'malformed-all',
          ].includes(profile)
        )
          req.jf = context(profile);
        next();
      });
      if (process.env.VENARYO_QA_WEB_DIST) {
        const dist = process.env.VENARYO_QA_WEB_DIST;
        app.get('/jellyfin/web/', (_req, res) =>
          res.sendFile(join(dist, 'index.html'))
        );
        app.use('/jellyfin-web', express.static(dist));
      }
      app.use('/jellyfin', library);
      server = app.listen(0, '127.0.0.1');
      await once(server, 'listening');
      origin = 'http://127.0.0.1:' + server.address().port;
    },
    { timeout: 45_000 }
  );

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    await core?.flushPendingIds();
    await core?.closeDb();
    if (temp) await rm(temp, { recursive: true, force: true });
  });

  it('renders four distinct works instead of thirteen recent-episode descriptors, including when paged', async () => {
    const page = await shelf();
    assert.equal(feeds.get('recent').length, 13);
    assert.equal(page.Items.length, 4);
    assert.equal(page.TotalRecordCount, 4);
    assert.deepEqual(
      new Set(page.Items.map((x) => x.Name)),
      new Set(seasons.slice(0, 4).map(([n]) => n))
    );
    const first = await shelf('recent', 0, 2);
    const second = await shelf('recent', 2, 2);
    assert.deepEqual(
      [...first.Items, ...second.Items].map((i) => i.Id),
      page.Items.map((i) => i.Id)
    );
    assert.deepEqual((await shelf('recent', 4, 2)).Items, []);
  });

  it('keeps all thirteen variants at the correct coordinates and separates neighboring Disney seasons', async () => {
    await shelf();
    await shelf('earlier');
    for (const [i, group] of groups.slice(0, 4).entries()) {
      const members = i === 2 ? [...group, ...groups[4]] : group;
      const id = core.encodeItemId({
        k: 'series',
        t: 'series',
        i: group[0].card.id,
      });
      await core.flushPendingIds();
      const url = '/jellyfin/Shows/' + id;
      const seasonPage = await request(url + '/Seasons');
      const epPage = await request(url + '/Episodes');
      const expected = new Map();
      for (const { season, ep, video } of members) {
        const pos = [season, ep].join(':');
        expected.set(pos, [...(expected.get(pos) ?? []), video.id]);
      }
      assert.deepEqual(
        seasonPage.Items.map((s) => s.IndexNumber).sort(),
        [...new Set(members.map((r) => r.season))].sort()
      );
      assert.deepEqual(
        epPage.Items.map((e) =>
          [e.ParentIndexNumber, e.IndexNumber].join(':')
        ).sort(),
        [...expected.keys()].sort()
      );
      const meta = await getMeta(
        context('viewer-a'),
        'series',
        group[0].card.id
      );
      for (const episode of epPage.Items) {
        const d = (await core.decodeItemId(episode.Id)).descriptor;
        const versionIds =
          playTargets(meta, d)?.map((route) => route.videoId) ?? [];
        assert.deepEqual(
          versionIds.sort(),
          expected
            .get([episode.ParentIndexNumber, episode.IndexNumber].join(':'))
            .sort()
        );
      }
    }
  });

  it('keeps a 74-release anime in one card and exposes all 37 episodes and both editions', async () => {
    const readsBeforeListing = metadataReads.total;
    const page = await shelf('many-releases');
    assert.equal(page.TotalRecordCount, 1);
    assert.equal(page.Items.length, 1);
    const later = await shelf('many-releases', 1, 1);
    assert.deepEqual(later.Items, []);
    assert.equal(metadataReads.total, readsBeforeListing);
    const show = (await core.decodeItemId(page.Items[0].Id)).descriptor;
    const episodes = await request(
      '/jellyfin/Shows/' + page.Items[0].Id + '/Episodes'
    );
    assert.equal(metadataReads.total - readsBeforeListing, releases.length);
    assert.ok(metadataReads.peak <= 4);
    assert.deepEqual(
      episodes.Items.map((item) => item.IndexNumber),
      Array.from({ length: 37 }, (_, i) => i + 1)
    );
    const meta = await getMeta(context('viewer-a'), show.t, show.i);
    for (const item of episodes.Items) {
      const d = (await core.decodeItemId(item.Id)).descriptor;
      const ids = playTargets(meta, d)
        ?.map((target) => target.videoId)
        .sort();
      assert.deepEqual(ids, [
        'large-' + item.IndexNumber + '-0',
        'large-' + item.IndexNumber + '-1',
      ]);
    }
  });

  it('pages a mixed collection by proven work while keeping a homonymous remake and series', async () => {
    const parent = core.encodeItemId({
      k: 'boxset',
      t: collection.type,
      i: collection.id,
    });
    await core.flushPendingIds();
    const items = [];
    for (let index = 0; index < 4; index++) {
      const page = await request(
        '/jellyfin/Items?' +
          new URLSearchParams({
            ParentId: parent,
            StartIndex: String(index),
            Limit: '1',
            EnableTotalRecordCount: 'true',
          })
      );
      assert.equal(page.TotalRecordCount, 3);
      items.push(...page.Items);
    }
    assert.equal(items.length, 3);
    assert.deepEqual(
      items.map((i) => i.Type),
      ['Movie', 'Movie', 'Series']
    );
    const movieIds = await Promise.all(
      items
        .slice(0, 2)
        .map(async (i) => (await core.decodeItemId(i.Id)).descriptor.i)
    );
    assert.deepEqual(movieIds, [movie.id, remake.id]);
  });

  it('restores the missing second season through HTTP and resolves legacy playback and state coordinates', async () => {
    const old = {
      k: 'episode',
      t: 'series',
      i: shangriImdb,
      s: 1,
      e: 26,
      v: 'shangri-s1-26',
    };
    const shown = { ...old, s: 2, e: 1 };
    const viewer = context('viewer-a');
    const meta = await getMeta(viewer, 'series', shangriImdb);
    assert.deepEqual(
      playTargets(meta, old)?.map((target) => target.videoId),
      [old.v]
    );
    assert.deepEqual(
      (await catalogStateAliases(viewer, old))?.representative,
      shown
    );
    assert.ok(
      (await catalogStateAliases(viewer, shown))?.aliases.some(
        (alias) => alias.s === 1 && alias.e === 26 && alias.v === old.v
      )
    );

    const show = core.encodeItemId({
      k: 'series',
      t: 'series',
      i: shangriImdb,
    });
    const url = '/jellyfin/Shows/' + show;
    const seasons = await request(url + '/Seasons');
    assert.deepEqual(
      seasons.Items.map((item) => item.IndexNumber),
      [1, 2, 3]
    );
    const seasonTwo = await request(
      url +
        '/Episodes?' +
        new URLSearchParams({ SeasonId: seasons.Items[1].Id })
    );
    assert.deepEqual(
      seasonTwo.Items.map((item) => [item.ParentIndexNumber, item.IndexNumber]),
      Array.from({ length: 25 }, (_, i) => [2, i + 1])
    );
  });

  it('uses different boundaries for another series with several seasons collapsed into one', async () => {
    const show = core.encodeItemId({ k: 'series', t: 'series', i: oshiImdb });
    const url = '/jellyfin/Shows/' + show;
    const seasons = await request(url + '/Seasons');
    assert.deepEqual(
      seasons.Items.map((item) => item.IndexNumber),
      [1, 2, 3]
    );
    const episodes = await request(url + '/Episodes');
    assert.deepEqual(
      [1, 2, 3].map(
        (season) =>
          episodes.Items.filter((item) => item.ParentIndexNumber === season)
            .length
      ),
      [11, 13, 11]
    );
    const meta = await getMeta(context('viewer-a'), 'series', oshiImdb);
    const link = {
      k: 'episode',
      t: 'series',
      i: oshiImdb,
      s: 1,
      e: 25,
      v: 'oshi-s1-25',
    };
    assert.deepEqual(
      playTargets(meta, link)?.map((target) => target.videoId),
      [link.v]
    );
  });

  it('uses only videos that prove the member and episode coordinates', async () => {
    const profile = 'malformed-provider';
    await shelf('recent', 0, 100, profile);
    const group = groups[0];
    const id = core.encodeItemId({
      k: 'series',
      t: 'series',
      i: group[1].card.id,
    });
    await core.flushPendingIds();
    const output = await request(
      '/jellyfin/Shows/' + id + '/Episodes',
      profile
    );
    assert.deepEqual(
      output.Items.map((ep) => [ep.ParentIndexNumber, ep.IndexNumber]),
      [
        [2, 10],
        [2, 13],
      ]
    );
    const meta = await getMeta(context(profile), 'series', group[1].card.id);
    for (const ep of output.Items) {
      const d = (await core.decodeItemId(ep.Id)).descriptor;
      assert.deepEqual(
        playTargets(meta, d)?.map((r) => r.videoId),
        [group.find((r) => r.ep === ep.IndexNumber).video.id]
      );
    }
  });

  it('applies the same evidence gate with no siblings and with no trustworthy detail at all', async () => {
    const read = async (feed, member, viewer) => {
      await shelf(feed, 0, 100, viewer);
      const item = core.encodeItemId({
        k: 'series',
        t: 'series',
        i: member.card.id,
      });
      await core.flushPendingIds();
      const page = await request(
        '/jellyfin/Shows/' + item + '/Episodes',
        viewer
      );
      return page.Items.map((ep) => [ep.ParentIndexNumber, ep.IndexNumber]);
    };
    const single = await read(
      'single-member',
      groups[1][2],
      'malformed-single'
    );
    const none = await read(
      'no-trustworthy-member',
      groups[1][0],
      'malformed-all'
    );
    assert.deepEqual({ single, none }, { single: [[1, 10]], none: [] });
  });

  it('refuses ambiguous names, a contradictory year, a special, a conflicting display title, and an unknown title', async () => {
    const original = seasons[0][0];
    const controls = [
      preview(homonym, 2026, 1, 1, 0),
      preview(homonym, 2026, 1, 1, 1),
      preview(original, 1980, 2, 14, 0),
      preview(original, 2026, 0, 1, 0),
      { ...preview(original, 2026, 2, 15, 0), name: 'Other catalogue title' },
      preview('A separate fixture with no verified parent', 2026, 1, 1, 0),
    ];
    const projected = await core.projectCatalogWorks(
      core.catalogWorkScope(configRevision, 'controls'),
      controls,
      engine
    );
    assert.deepEqual(
      projected.map((p) => p.item.id),
      controls.map((p) => p.id)
    );
    assert.ok(projected.every((p) => !p.work));
  });

  it(
    'shows each work once in the built web client',
    { skip: !process.env.VENARYO_QA_WEB_DIST },
    async () => {
      const { checkShelf } =
        await import('./catalog-episode-identities.browser.mjs');
      await checkShelf(
        origin,
        core.viewId('series', 'recent'),
        seasons.slice(0, 4).map(([name]) => name)
      );
    }
  );

  it('does not leak one profile’s learned aliases or favorite into a second profile', async () => {
    await shelf();
    const [source] = groups[0];
    const a = context('viewer-a'),
      b = context('viewer-b');
    const scope = (c) => core.catalogWorkScope(c.scope(), c.profile.id);
    assert.ok(await core.catalogWorkFor(scope(a), 'series', source.card.id));
    assert.ok(!(await core.catalogWorkFor(scope(b), 'series', source.card.id)));
    const identity = core.identityFor({
      kind: 'series',
      type: 'series',
      baseId: source.card.id,
    });
    await core
      .getWatchStateProvider()
      .record(a.watch, { type: 'favorite', identity });
    const aPage = await shelf();
    const bPage = await shelf('recent', 0, 100, 'viewer-b');
    const row = (page) => page.Items.find((i) => i.Name === seasons[0][0]);
    assert.equal(row(aPage)?.UserData.IsFavorite, true);
    assert.equal(row(bPage)?.UserData.IsFavorite, false);
  });
});
