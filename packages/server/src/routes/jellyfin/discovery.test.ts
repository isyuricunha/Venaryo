import { it, expect, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { JellyfinRequestContext } from './context.js';
vi.mock('@aiostreams/core', async () => {
  const path = new URL('../../../../core/dist/', import.meta.url).pathname;
  await import(path + 'config/index.js');
  return {
    ...(await import(path + 'db/db.js')),
    ...(await import(path + 'db/sql.js')),
    ...(await import(path + 'config/index.js')),
    createLogger: () => ({ warn: console.warn }),
    encodeItemId: ({ k }: { k: string }) =>
      (k === 'series' ? '1' : '2').repeat(32),
    decodeItemId: (id: string) => ({
      kind: 'descriptor',
      descriptor: { k: id.startsWith('1') ? 'series' : 'episode' },
    }),
    flushPendingIds: async () => {},
    releaseTime: Date.parse,
    isPlayable: () => true,
    FULL_SUPPORT: {},
  };
});
vi.mock('./items.js', () => ({ episodesForSeries: vi.fn() }));
vi.mock('./resolve.js', () => ({
  playTargetFor: async () => ({ type: 'series', videoId: 'tt1234567:1:1' }),
}));

it('scopes feedback, requires both filters on one version and remembers read episodes', async () => {
  vi.stubEnv('SECRET_KEY', '0'.repeat(64));
  vi.stubEnv('BASE_URL', 'http://localhost:3000');
  const dir = await mkdtemp(join(tmpdir(), 'discovery-'));
  const { initDb, closeDb, encodeItemId, initialiseConfig } =
    await import('@aiostreams/core');
  try {
    const db = await initDb('sqlite://' + join(dir, 'fixture.db'));
    await initialiseConfig();
    const { updateInterest, interests, scan, episodeAlerts, suggestions } =
      await import('./discovery.js');
    await db.exec(
      "INSERT INTO users(uuid,password_hash,config,config_salt) VALUES ('fixture','x','{}','x')"
    );
    const item = encodeItemId({ k: 'series', t: 'series', i: 'tt1234567' });
    const episode = encodeItemId({
      k: 'episode',
      t: 'series',
      i: 'tt1234567',
      v: 'tt1234567:1:1',
      s: 1,
      e: 1,
    });
    const { episodesForSeries } = await import('./items.js');
    vi.mocked(episodesForSeries).mockResolvedValue({
      seriesItem: { Name: 'Series' },
      episodes: [
        {
          Id: episode,
          PremiereDate: new Date(Date.now() - 3600000).toISOString(),
        },
      ],
    } as never);
    const streams = ['720p', '1080p'].map((resolution, i) => ({
      url: 'https://example.org',
      parsedFile: { resolution, languages: [i ? 'English' : 'Portuguese'] },
    }));
    const ctx = {
      uuid: 'fixture',
      scope: () => 'fixture',
      metas: new Map(),
      profile: { id: 'a' },
      watch: { uuid: 'fixture', profile: 'a' },
      engine: async () => ({ getStreams: async () => ({ data: { streams } }) }),
    } as unknown as JellyfinRequestContext;
    const other = { ...ctx, profile: { ...ctx.profile, id: 'b' } };
    expect(await suggestions(ctx)).toEqual({ history: [], trending: [] });
    await updateInterest(ctx, { action: 'follow', item, value: true });
    await updateInterest(ctx, { action: 'react', item, value: 'like' });
    expect((await interests(other)).items).toHaveLength(0);
    await updateInterest(ctx, {
      action: 'preferences',
      language: 'Portuguese',
      resolution: '1080p',
    });
    await db.exec('UPDATE viewer_interests SET followed=1');
    await scan(ctx);
    expect(await episodeAlerts(ctx)).toHaveLength(0);
    streams[1].parsedFile.languages = ['Portuguese'];
    await db.exec('UPDATE viewer_interests SET checked=0');
    await scan(ctx);
    const alerts = await episodeAlerts(ctx);
    expect(alerts).toHaveLength(1);
    expect(await episodeAlerts(other)).toHaveLength(0);
    await updateInterest(ctx, { action: 'read', alert: alerts[0].id });
    await db.exec('UPDATE viewer_interests SET checked=0');
    await scan(ctx);
    expect(await episodeAlerts(ctx)).toHaveLength(0);
    await updateInterest(ctx, { action: 'follow', item, value: false });
    expect((await interests(ctx)).items[0]).toMatchObject({
      reaction: 'like',
      followed: null,
    });
  } finally {
    await closeDb();
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true, force: true });
  }
}, 30000);
