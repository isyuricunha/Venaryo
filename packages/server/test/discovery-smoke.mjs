// Run from packages/server with node --import tsx test/discovery-smoke.mjs.
// Uses only public catalog metadata, temporary SQLite and synthetic versions.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { rank, seedTitles } from '../../web/src/features/discovery/rank.ts';
const dir = await mkdtemp(join(tmpdir(), 'ven-discovery-'));
Object.assign(process.env, {
  SECRET_KEY: randomBytes(32).toString('hex'),
  BASE_URL: 'https://viewer.example.org',
  DATA_FOLDER: dir,
  LOG_LEVEL: 'error',
  NODE_ENV: 'test',
});
const catalog = (path) =>
  JSON.parse(
    execFileSync('curl', [
      '-fsSL',
      '--max-time',
      '20',
      'https://v3-cinemeta.strem.io/' + path,
    ])
  );
const { metas } = catalog('catalog/movie/top.json');
const { meta } = catalog('meta/series/tt0903747.json');
const core = await import('@aiostreams/core');
const original = globalThis.fetch;
const out = [];
globalThis.fetch = async (url, init) => {
  if (!String(url).startsWith('https://discord.com/api/webhooks/'))
    throw Error('Unexpected HTTP');
  out.push(JSON.parse(init.body));
  return Response.json({ id: 'fixture', embeds: [] });
};
try {
  const db = await core.initDb('sqlite://' + join(dir, 'fixture.db'));
  await core.initialiseConfig();
  const { interests, updateInterest, scan, episodeAlerts, suggestions } =
    await import('../src/routes/jellyfin/discovery.ts');
  const uuid = '73bb3595-a71b-443b-a4c9-39c6288aa770';
  await db.exec(
    "INSERT INTO users(uuid,password_hash,config,config_salt) VALUES (?, 'fixture','{}','fixture')",
    [uuid]
  );
  const build = {
    uuid,
    userId: 'a',
    serverId: 'fixture',
    listVersions: false,
    markUnaired: true,
  };
  const streams = ['720p', '1080p'].map((resolution, i) => ({
    url: 'https://example.invalid/test',
    parsedFile: {
      resolution,
      languages: [i ? 'English' : 'Portuguese (Brazil)'],
    },
  }));
  const context = (profile) => ({
    uuid,
    profile: { id: profile },
    watch: { uuid, profile },
    build: { ...build, userId: profile },
    scope: () => profile,
    metas: new Map(),
    engine: async () => ({ getStreams: async () => ({ data: { streams } }) }),
  });
  const a = context('a'),
    b = context('b');
  const titles = metas.map((m) => core.buildContentItem(build, m));
  const item = core.encodeItemId({ k: 'series', t: 'series', i: meta.id });
  await core.flushPendingIds();
  await updateInterest(a, {
    action: 'react',
    item: titles[0].Id,
    value: 'like',
  });
  const signals = (await interests(a)).items;
  const info = await suggestions(a);
  const seeds = seedTitles(signals, info).map(([id, w]) => [
    titles.find((t) => t.Id === id),
    w,
  ]);
  const picks = rank(titles, signals, info, seeds, new Set(), 0, 12);
  assert.ok(picks.length > 0);
  assert.ok(picks.every((t) => t.Id !== titles[0].Id));
  console.log(
    'Catalog',
    titles.length,
    'seed',
    titles[0].Name,
    'recommendations',
    picks.length,
    picks.slice(0, 3).map((t) => t.Name)
  );
  await updateInterest(a, { action: 'follow', item, value: true });
  const prefs = {
    action: 'preferences',
    language: 'Portuguese (Brazil)',
    resolution: '1080p',
  };
  await updateInterest(a, {
    ...prefs,
    webhook:
      'https://discord.com/api/webhooks/123456789012345678/' + 'x'.repeat(60),
  });
  await updateInterest(a, prefs);
  assert.equal((await interests(a)).discord, true);
  assert.equal((await interests(b)).discord, false);
  assert.deepEqual((await interests(b)).items, []);
  meta.videos.at(-1).released = new Date(Date.now() - 60000).toISOString();
  a.metas.set('series|' + meta.id, Promise.resolve(meta));
  const check = async () => {
    await db.exec(
      'UPDATE viewer_interests SET checked=0,followed=1 WHERE followed IS NOT NULL'
    );
    await scan(a);
  };
  await check();
  assert.equal((await episodeAlerts(a)).length, 0);
  streams[1].parsedFile.languages = ['Portuguese (Brazil)'];
  await check();
  const alerts = await episodeAlerts(a);
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].title, meta.name);
  assert.match(alerts[0].body, /S5E16.*1080p.*Portuguese/);
  assert.deepEqual(await episodeAlerts(b), []);
  assert.equal(out.length, 1);
  assert.ok(JSON.stringify(out).includes(meta.name));
  assert.deepEqual(out[0].allowed_mentions.parse, []);
  await updateInterest(b, { action: 'read', alert: alerts[0].id });
  assert.equal((await episodeAlerts(a)).length, 1);
  await updateInterest(a, { action: 'read', alert: alerts[0].id });
  await check();
  assert.equal(out.length, 1);
  assert.deepEqual(await episodeAlerts(a), []);
  console.log(
    'PASS',
    alerts[0].title,
    alerts[0].body,
    'profiles isolated, one intercepted Discord request, no duplicates'
  );
} finally {
  globalThis.fetch = original;
  await core.closeDb();
  await rm(dir, { recursive: true, force: true });
}
process.exit(0);
