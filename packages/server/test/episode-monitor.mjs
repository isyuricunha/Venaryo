// node --import tsx test/episode-monitor.mjs
// Real SQLite, encrypted accounts, profiles, configuration and timers. No HTTP or player.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as wait } from 'node:timers/promises';
const dir = await mkdtemp(join(tmpdir(), 'episode-monitor-'));
Object.assign(process.env, {
  SECRET_KEY: randomBytes(32).toString('hex'),
  BASE_URL: 'https://example.invalid',
  DATA_FOLDER: dir,
  LOG_LEVEL: 'warn',
  NODE_ENV: 'test',
});
const originalFetch = globalThis.fetch;
const originalNow = Date.now;
let clockOffset = 0;
Date.now = () => originalNow() + clockOffset;
const core = await import('@aiostreams/core');
let db = await core.initDb('sqlite://' + join(dir, 'monitor.db'));
await core.initialiseConfig();
const {
  startEpisodeMonitor,
  stopEpisodeMonitor,
  episodeHistory,
  episodeStatus,
} = await import('../src/routes/jellyfin/episode-monitor.ts');
const { updateInterest, episodeAlerts, interests } =
  await import('../src/routes/jellyfin/discovery.ts');
try {
  const meta = {
    id: 'tt0903747',
    type: 'series',
    name: 'Test show',
    videos: [
      {
        id: 'tt0903747:1:1',
        season: 1,
        episode: 1,
        released: new Date(Date.now() - 60000).toISOString(),
      },
    ],
  };
  const item = core.encodeItemId({ k: 'series', t: 'series', i: meta.id });
  const viewers = [];
  for (let n = 0; n < 5; n++) {
    const { uuid } = await core.UserRepository.createUser(
      {
        presets: [],
        checkOwned: true,
        formatter: { id: 'gdrive' },
        sortCriteria: { global: [] },
        profiles: [
          { id: '', name: 'Owner' },
          { id: 'viewer', name: 'Viewer' },
        ],
      },
      randomBytes(16).toString('hex')
    );
    for (const id of ['', 'viewer']) {
      const ctx = { uuid, profile: { id } };
      viewers.push(ctx);
      await updateInterest(ctx, { action: 'follow', item, value: true });
      if (id)
        await updateInterest(ctx, {
          action: 'preferences',
          resolution: '720p',
          language: '',
        });
    }
  }
  await db.exec('UPDATE viewer_interests SET followed=1');
  await core.settingsStore.set(
    'jellyfin.deniedViewers',
    [viewers[0].uuid],
    'test'
  );
  let active = 0,
    peak = 0,
    metadata = 0,
    streams = 0;
  core.AIOStreams.prototype.initialise = async function () {
    return this;
  };
  core.AIOStreams.prototype.getMeta = async () => {
    metadata++;
    active++;
    peak = Math.max(peak, active);
    await wait(50);
    active--;
    return { data: meta };
  };
  core.AIOStreams.prototype.getStreams = async () => {
    streams++;
    return {
      data: {
        streams: [
          {
            url: 'https://example.invalid/movie',
            parsedFile: { resolution: '1080p', languages: ['English'] },
          },
        ],
      },
    };
  };
  async function cycle(start = true) {
    const previous = episodeStatus().last;
    if (start) startEpisodeMonitor();
    for (let n = 0; n < 500; n++) {
      await wait(20);
      if (episodeStatus().last !== previous && !episodeStatus().running)
        return episodeStatus();
    }
    throw Error('Cycle timed out');
  }
  assert.equal(episodeStatus().minutes, 5);
  const first = await cycle();
  console.log(first, { peak, metadata, streams });
  assert.equal(first.checked, 8);
  assert.equal(first.alerts, 4);
  assert.equal(first.errors, 0);
  assert.equal(first.skipped, 2);
  assert.ok(peak <= 3 && peak > 0);
  assert.equal(metadata, 4);
  assert.equal(streams, 4);
  for (const [i, viewer] of viewers.entries())
    assert.equal(
      (await episodeAlerts(viewer)).length,
      i >= 2 && i % 2 === 0 ? 1 : 0
    );
  assert.equal((await cycle()).checked, 0);
  await core.settingsStore.set('jellyfin.episodeCheckMinutes', 0, 'test');
  assert.equal(episodeStatus().next, null);
  await db.exec('UPDATE viewer_interests SET checked=0');
  await core.settingsStore.set('jellyfin.episodeCheckMinutes', 1, 'test');
  const second = await cycle(false);
  assert.ok(Math.abs(second.next - second.last - 60000) < 500);
  assert.equal(second.alerts, 0);
  assert.equal(second.checked, 8);
  if (process.argv.includes('--wait-cycle')) {
    meta.videos.push({ ...meta.videos[0], id: 'tt0903747:1:2', episode: 2 });
    for (let n = 0; n < 750 && episodeStatus().last === second.last; n++)
      await wait(100);
    const third = episodeStatus();
    console.log('Automatic cycle', third);
    assert.ok(third.last > second.last);
    assert.equal(third.alerts, 4);
    assert.equal(third.errors, 0);
    assert.equal((await episodeAlerts(viewers[2])).length, 2);
  }
  // Invites and Discord create separate accounts with the same parentConfig.
  const password = randomBytes(16).toString('hex');
  const parent = await core.UserRepository.createUser(
    {
      presets: [],
      checkOwned: true,
      formatter: { id: 'gdrive' },
      sortCriteria: { global: [] },
    },
    password
  );
  const owner = { uuid: parent.uuid, profile: { id: '' } };
  async function linked() {
    const { uuid } = await core.UserRepository.createUser(
      {
        parentConfig: { uuid: owner.uuid, password, mergeStrategies: {} },
        presets: [],
      },
      randomBytes(16).toString('hex'),
      null,
      {
        parentUuid: owner.uuid,
        skipAddonReachability: true,
        bypassAccessKey: true,
      }
    );
    return { uuid, profile: { id: '' } };
  }
  const a = await linked(),
    b = await linked();
  assert.equal(new Set([owner.uuid, a.uuid, b.uuid]).size, 3);
  await updateInterest(a, { action: 'react', item, value: 'like' });
  await updateInterest(a, { action: 'follow', item, value: true });
  assert.deepEqual((await interests(b)).items, []);
  await updateInterest(b, { action: 'follow', item, value: true });
  await updateInterest(b, {
    action: 'preferences',
    language: '',
    resolution: '720p',
  });
  assert.equal((await interests(a)).resolution, '');
  assert.equal((await interests(b)).items[0].reaction, null);
  assert.deepEqual((await interests(owner)).items, []);
  await db.exec('UPDATE viewer_interests SET followed=1 WHERE uuid IN (?,?)', [
    a.uuid,
    b.uuid,
  ]);
  const result = await cycle();
  assert.equal(result.errors, 0);
  assert.ok((await episodeAlerts(a)).length > 0);
  assert.deepEqual(await episodeAlerts(b), []);
  assert.deepEqual(await episodeAlerts(owner), []);
  console.log(
    'PASS independent linked accounts with a shared parent, separate feedback, follows, filters and alerts'
  );
  console.log(
    'PASS independent checks, cache isolation, worker limit, blocked accounts, pause, resume and deduplication'
  );

  const hook =
    'https://discord.com/api/webhooks/123456789012345678/' + 'x'.repeat(60);
  const setHook = (webhook) =>
    updateInterest(a, {
      action: 'preferences',
      language: '',
      resolution: '',
      webhook,
    });
  await setHook(hook);
  let attempts = 0,
    status = 503;
  globalThis.fetch = async (url) => {
    assert.equal(String(url), hook + '?wait=true');
    attempts++;
    if (status === 0) throw Error('Network failure ' + hook);
    return status === 200
      ? Response.json({ id: 'ack' })
      : new Response(null, { status, headers: { 'Retry-After': '600' } });
  };
  async function premiere(n) {
    meta.videos.push({ ...meta.videos[0], id: 'tt0903747:1:' + n, episode: n });
    await db.exec('UPDATE viewer_interests SET checked=0 WHERE uuid=?', [
      a.uuid,
    ]);
    await cycle();
  }
  // Advance the whole test clock, not one queue row: Discord's shared
  // deadline and each delivery's persisted due time must both have elapsed.
  const ready = async () => {
    const { due } = await db.one(
      'SELECT MIN(discord_due) AS due FROM episode_alerts WHERE discord_due IS NOT NULL'
    );
    assert.notEqual(due, null);
    clockOffset += Math.max(0, Number(due) - Date.now() + 1);
  };
  const latest = async () => (await episodeHistory()).history[0];
  await premiere(10);
  assert.equal(attempts, 1);
  assert.equal((await latest()).failures['Discord HTTP 503'], 1);
  assert.equal((await episodeHistory()).pending, 1);
  await stopEpisodeMonitor();
  await core.closeDb();
  db = await core.initDb('sqlite://' + join(dir, 'monitor.db'));
  assert.equal((await latest()).retries, 1);
  await cycle();
  assert.equal(attempts, 1);
  await ready();
  status = 429;
  await cycle();
  assert.equal(attempts, 2);
  assert.equal((await latest()).failures['Discord HTTP 429'], 1);
  assert.ok(
    (
      await db.one(
        'SELECT discord_due FROM episode_alerts WHERE discord_due IS NOT NULL'
      )
    ).discord_due >
      Date.now() + 590000
  );
  await cycle();
  assert.equal(attempts, 2);
  await ready();
  status = 200;
  await cycle();
  assert.equal((await latest()).delivered, 1);
  assert.equal((await episodeHistory()).pending, 0);
  await cycle();
  assert.equal(attempts, 3);
  const failedChecks = (await episodeHistory(true)).history;
  assert.equal(failedChecks.length, 2);
  assert.ok(failedChecks.every((entry) => entry.errors > 0));
  status = 404;
  await premiere(11);
  assert.equal((await latest()).abandoned, 1);
  assert.equal((await episodeHistory()).pending, 0);
  status = 0;
  await premiere(12);
  assert.equal((await episodeHistory()).pending, 1);
  await setHook(hook.replace('xxx', 'yyy'));
  await ready();
  await cycle();
  assert.equal(attempts, 5);
  assert.equal((await episodeHistory()).pending, 0);
  await setHook(hook);
  await premiere(13);
  for (let i = 0; i < 5; i++) {
    await ready();
    await cycle();
  }
  assert.equal(attempts, 11);
  assert.equal((await latest()).abandoned, 1);
  assert.equal((await episodeHistory()).pending, 0);
  assert.ok(!JSON.stringify(await episodeHistory()).includes('xxx'));
  assert.ok(!JSON.stringify(await episodeHistory()).includes(meta.name));
  console.log(
    'PASS stored history, restart, 503/429, retry success, permanent failure, destination change, retry limit and redaction'
  );
  // Simulate an administrative suspension while a source lookup is pending.
  // The blocked profile must not create a receipt or send to Discord, and
  // reopening access must resume this interrupted check without waiting.
  status = 200;
  await db.exec('UPDATE viewer_interests SET checked=?', [Date.now()]);
  const initialAlerts = (await episodeAlerts(a)).length;
  const originalStreams = core.AIOStreams.prototype.getStreams;
  let suspended = false;
  core.AIOStreams.prototype.getStreams = async function (...args) {
    const result = await originalStreams.apply(this, args);
    if (!suspended) {
      suspended = true;
      await core.settingsStore.set(
        'jellyfin.deniedViewers',
        [viewers[0].uuid, a.uuid],
        'test'
      );
    }
    return result;
  };
  await premiere(14);
  assert.equal(suspended, true);
  assert.equal((await episodeAlerts(a)).length, initialAlerts);
  assert.equal(attempts, 11);
  core.AIOStreams.prototype.getStreams = originalStreams;
  await core.settingsStore.set(
    'jellyfin.deniedViewers',
    [viewers[0].uuid],
    'test'
  );
  await cycle();
  assert.equal((await episodeAlerts(a)).length, initialAlerts + 1);
  assert.equal(attempts, 12);
  console.log(
    'PASS suspended during lookup; no new alert or delivery, and automatic resume'
  );
  await db.exec('UPDATE viewer_interests SET checked=?', [Date.now()]);
  let lookupFinished = 0;
  core.AIOStreams.prototype.getStreams = async function (...args) {
    const result = await originalStreams.apply(this, args);
    clockOffset += 5000;
    lookupFinished = Date.now();
    return result;
  };
  await premiere(15);
  core.AIOStreams.prototype.getStreams = originalStreams;
  const newest = (await episodeAlerts(a))[0];
  assert.equal(newest.body.startsWith('S1E15'), true);
  assert.ok(lookupFinished && newest.created >= lookupFinished);
  console.log('PASS episode creation time reflects the completed lookup');
} finally {
  globalThis.fetch = originalFetch;
  Date.now = originalNow;
  await stopEpisodeMonitor();
  await core.closeDb();
  await rm(dir, { recursive: true, force: true });
}
process.exit(0);
