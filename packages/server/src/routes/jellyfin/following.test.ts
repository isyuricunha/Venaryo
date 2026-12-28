import { it, expect, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { JellyfinRequestContext } from './context.js';
import type { WatchStateRow } from '@aiostreams/core';

// Real SQLite storage and follow mutations, with synthetic descriptor IDs
// and no provider/network dependencies. The ID codec has its own tests.
vi.mock('@aiostreams/core', async () => {
  const path = new URL('../../../../core/dist/', import.meta.url).pathname;
  await import(path + 'config/index.js');
  const descriptors = new Map<string, { k: string; t: string; i: string }>();
  const { createHash } = await import('node:crypto');
  return {
    ...(await import(path + 'db/db.js')),
    ...(await import(path + 'db/sql.js')),
    ...(await import(path + 'config/index.js')),
    encodeItemId: (d: { k: string; t: string; i: string }) => {
      const id = createHash('sha256')
        .update(JSON.stringify(d))
        .digest('hex')
        .slice(0, 32);
      descriptors.set(id, d);
      return id;
    },
    decodeItemId: (id: string) => {
      const descriptor = descriptors.get(id);
      return descriptor ? { kind: 'descriptor', descriptor } : null;
    },
    flushPendingIds: async () => {},
    seriesIdOf: (baseId: string) => baseId,
    seriesKeyOf: (baseId: string) => 's|' + baseId,
    createLogger: () => ({ warn: console.warn }),
    releaseTime: Date.parse,
    isPlayable: () => true,
    FULL_SUPPORT: {},
  };
});
vi.mock('./items.js', () => ({ episodesForSeries: vi.fn() }));
vi.mock('./resolve.js', () => ({
  playTargetFor: vi.fn(),
  catalogStateAliases: vi.fn().mockResolvedValue(undefined),
}));

it('uses explicit follows with no watch history while keeping viewer scopes and unfollow behavior', async () => {
  vi.stubEnv('SECRET_KEY', '0'.repeat(64));
  vi.stubEnv('BASE_URL', 'http://localhost:3000');
  const dir = await mkdtemp(join(tmpdir(), 'following-'));
  const core = await import('@aiostreams/core');
  try {
    const db = await core.initDb('sqlite://' + join(dir, 'fixture.db'));
    await core.initialiseConfig();
    const { updateInterest, interests } = await import('./discovery.js');
    const { listFollowedSeries, combineScheduledSeries } =
      await import('./following.js');
    const uuid = 'fixture';
    const otherUuid = 'other';
    for (const account of [uuid, otherUuid])
      await db.exec(
        "INSERT INTO users(uuid,password_hash,config,config_salt) VALUES (?,'x','{}','x')",
        [account]
      );
    const context = (uuid: string, id: string) =>
      ({
        uuid,
        profile: { id },
        watch: { uuid, profile: id },
      }) as JellyfinRequestContext;
    const a = context(uuid, 'a');
    const b = context(uuid, 'b');
    const c = context(otherUuid, 'a');
    const show = core.encodeItemId({
      k: 'series',
      t: 'series',
      i: 'tt1234567',
    });
    const anime = core.encodeItemId({
      k: 'series',
      t: 'anime',
      i: 'kitsu:123',
    });
    const film = core.encodeItemId({ k: 'movie', t: 'movie', i: 'tt2345678' });
    await core.flushPendingIds();
    expect(
      await updateInterest(a, { action: 'follow', item: film, value: true })
    ).toBe(false);
    expect(
      await updateInterest(a, { action: 'follow', item: show, value: true })
    ).toBe(true);
    expect(
      await updateInterest(a, { action: 'follow', item: anime, value: true })
    ).toBe(true);
    expect(
      await updateInterest(b, { action: 'follow', item: anime, value: true })
    ).toBe(true);
    expect((await interests(a)).items).toHaveLength(2);
    expect(await db.query('SELECT * FROM watch_state')).toEqual([]);
    // An undecodable legacy ID does not hide valid subscriptions. The same
    // old ID may be followed by multiple profiles, with their own reactions
    // and queued alerts.
    const orphan = 'f'.repeat(32);
    for (const [profile, reaction] of [
      ['a', 'like'],
      ['b', 'dislike'],
    ]) {
      await db.exec(
        'INSERT INTO viewer_interests(uuid,profile,item,followed,checked,changed,reaction) VALUES (?,?,?,?,?,?,?)',
        [uuid, profile, orphan, 1, 5, 1, reaction]
      );
      await db.exec(
        'INSERT INTO episode_alerts(uuid,profile,item,episode,id,title,body,created) VALUES (?,?,?,?,?,?,?,?)',
        [
          uuid,
          profile,
          orphan,
          'e'.repeat(32),
          'alert-' + profile,
          'Old',
          'S1E1',
          1,
        ]
      );
    }
    expect(
      await updateInterest(a, { action: 'follow', item: orphan, value: true })
    ).toBe(false);
    expect(
      await updateInterest(a, { action: 'react', item: orphan, value: 'hide' })
    ).toBe(false);
    expect(
      await updateInterest(c, { action: 'follow', item: orphan, value: false })
    ).toBe(true);
    expect((await interests(c)).items).toEqual([]);
    await expect(
      updateInterest(a, { action: 'follow', item: 'malformed', value: false })
    ).rejects.toThrow();
    const explicit = await listFollowedSeries(a, 100);
    expect(explicit.map((row) => row.baseId).sort()).toEqual([
      'kitsu:123',
      'tt1234567',
    ]);
    expect(explicit.find((row) => row.baseId === 'kitsu:123')?.mediaType).toBe(
      'anime'
    );
    expect(await listFollowedSeries(b, 100)).toMatchObject([
      { baseId: 'kitsu:123' },
    ]);
    expect(await listFollowedSeries(c, 100)).toEqual([]);
    // Removal of a valid-format obsolete ID is idempotent and does not
    // authorize a new follow, reaction or write to another profile.
    for (let repeat = 0; repeat < 2; repeat++)
      expect(
        await updateInterest(a, {
          action: 'follow',
          item: orphan,
          value: false,
        })
      ).toBe(true);
    expect(
      (await interests(a)).items.find((row) => row.item === orphan)
    ).toMatchObject({ reaction: 'like', followed: null });
    expect(
      (await interests(b)).items.find((row) => row.item === orphan)
    ).toMatchObject({ reaction: 'dislike', followed: 1 });
    expect(
      await db.query('SELECT profile,id FROM episode_alerts ORDER BY profile')
    ).toEqual([{ profile: 'b', id: 'alert-b' }]);
    expect(
      await db.query(
        'SELECT profile,checked FROM viewer_interests WHERE item=? ORDER BY profile',
        [orphan]
      )
    ).toEqual([
      { profile: 'a', checked: 0 },
      { profile: 'b', checked: 5 },
    ]);
    expect(
      await updateInterest(a, {
        action: 'follow',
        item: 'd'.repeat(32),
        value: false,
      })
    ).toBe(true);
    expect(
      (await interests(a)).items.some((row) => row.item === 'd'.repeat(32))
    ).toBe(false);
    // The calendar can use this descriptor before either a favorite or a
    // watch-state row exists. Once present, watch state enriches the same show.
    expect(combineScheduledSeries(explicit, [], [], 100)).toEqual(explicit);
    const watched = {
      mediaType: 'series',
      baseId: 'tt1234567',
      seriesKey: core.seriesKeyOf('tt1234567'),
      matchKey: 's|tmdb:1',
      kind: 'series',
      dropped: false,
    } as WatchStateRow;
    const merged = combineScheduledSeries(explicit, [watched], [watched], 100);
    expect(merged).toHaveLength(2);
    expect(merged.find((row) => row.baseId === watched.baseId)).toBe(watched);
    // Unfollowing removes the explicit subscription but does not erase an
    // independent history or favorite, and never affects the other profile.
    await updateInterest(a, { action: 'follow', item: show, value: false });
    await updateInterest(a, { action: 'follow', item: anime, value: false });
    expect(await listFollowedSeries(a, 100)).toEqual([]);
    expect(combineScheduledSeries([], [watched], [], 100)).toEqual([watched]);
    expect((await listFollowedSeries(b, 100)).length).toBe(1);
    expect(await listFollowedSeries(c, 100)).toEqual([]);
  } finally {
    await core.closeDb();
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true, force: true });
  }
}, 30000);

it('unifies proven catalogue aliases without copying follows, receipts, or positions between profiles and episodes', async () => {
  vi.stubEnv('SECRET_KEY', '0'.repeat(64));
  vi.stubEnv('BASE_URL', 'http://localhost:3000');
  const dir = await mkdtemp(join(tmpdir(), 'catalog-state-'));
  const core = await import('@aiostreams/core');
  const resolve = await import('./resolve.js');
  try {
    const db = await core.initDb('sqlite://' + join(dir, 'fixture.db'));
    await core.initialiseConfig();
    const { interests, updateInterest, episodeAlerts } =
      await import('./discovery.js');
    const { groupedPersonalIds, personalGroups } =
      await import('./personal-catalog-groups.js');
    const series = (i: string) => ({ k: 'series' as const, t: 'anime', i });
    const episode = (i: string, s: number, e: number) => ({
      k: 'episode' as const,
      t: 'anime',
      i,
      s,
      e,
      v: i + ':' + s + ':' + e,
    });
    const primary = series('original'),
      alternate = series('audio-variant'),
      sequel = series('different-cour');
    const mainEp = episode('original', 2, 12),
      dubEp = episode('audio-variant', 1, 12);
    const differentEp = episode('original', 1, 12);
    const show = core.encodeItemId(primary),
      dub = core.encodeItemId(alternate),
      other = core.encodeItemId(sequel);
    const ep = core.encodeItemId(mainEp),
      epDub = core.encodeItemId(dubEp),
      firstSeason = core.encodeItemId(differentEp);
    vi.mocked(resolve.catalogStateAliases).mockImplementation(
      async (ctx, d) => {
        if (ctx.profile.id !== 'one') return;
        if (d.k === 'series' && ['original', 'audio-variant'].includes(d.i))
          return { representative: primary, aliases: [primary, alternate] };
        if (d.k === 'episode' && [mainEp.v, dubEp.v].includes(d.v))
          return { representative: mainEp, aliases: [mainEp, dubEp] };
      }
    );
    const a = {
      uuid: 'account',
      profile: { id: 'one' },
      scope: () => 'revision',
    } as JellyfinRequestContext;
    const b = { ...a, profile: { id: 'two' } } as JellyfinRequestContext;
    await db.exec(
      "INSERT INTO users(uuid,password_hash,config,config_salt) VALUES ('account','x','{}','x')"
    );
    const now = Date.now();
    for (const profile of ['one', 'two']) {
      for (const [item, time, reaction] of [
        [show, 10, 'like'],
        [dub, 20, 'dislike'],
      ] as const)
        await db.exec(
          'INSERT INTO viewer_interests(uuid,profile,item,followed,checked,changed,reaction) VALUES (?,?,?,?,?,?,?)',
          ['account', profile, item, time, 0, time, reaction]
        );
      for (const [item, id, episode] of [
        [show, '00000000-0000-4000-9000-000000000001', ep],
        [dub, '00000000-0000-4000-9000-000000000002', epDub],
      ]) {
        const receipt =
          profile === 'one'
            ? id
            : id.slice(0, -1) + (id.endsWith('1') ? '3' : '4');
        await db.exec(
          'INSERT INTO episode_alerts(uuid,profile,item,episode,id,title,body,created) VALUES (?,?,?,?,?,?,?,?)',
          [
            'account',
            profile,
            item,
            episode,
            receipt,
            'Synthetic',
            'Episode',
            now,
          ]
        );
      }
    }
    const before = (await interests(a)).items;
    expect(before).toEqual([{ item: show, reaction: 'dislike', followed: 10 }]);
    expect((await interests(b)).items).toHaveLength(2);
    expect(
      await updateInterest(a, { action: 'follow', item: dub, value: true })
    ).toBe(true);
    expect((await interests(a)).items[0].followed).toBe(10);
    await updateInterest(a, { action: 'react', item: dub, value: 'hide' });
    expect((await interests(a)).items[0].reaction).toBe('hide');
    const alerts = await episodeAlerts(a);
    expect(alerts).toHaveLength(1);
    expect(await episodeAlerts(b)).toHaveLength(2);
    await updateInterest(a, { action: 'read', alert: alerts[0].id });
    expect(await episodeAlerts(a)).toHaveLength(0);
    expect(await episodeAlerts(b)).toHaveLength(2);
    const ids = [epDub, firstSeason, other, ep];
    expect(groupedPersonalIds(ids, await personalGroups(a, ids))).toEqual([
      [epDub, ep],
      [firstSeason],
      [other],
    ]);
    await updateInterest(a, { action: 'follow', item: show, value: false });
    expect((await interests(a)).items).toEqual([
      { item: show, reaction: 'hide', followed: null },
    ]);
    expect(
      await db.query("SELECT id FROM episode_alerts WHERE profile='one'")
    ).toEqual([]);
    expect((await interests(b)).items).toHaveLength(2);
  } finally {
    await core.closeDb();
    await rm(dir, { recursive: true, force: true });
    vi.unstubAllEnvs();
    vi.mocked(resolve.catalogStateAliases).mockReset();
  }
});
