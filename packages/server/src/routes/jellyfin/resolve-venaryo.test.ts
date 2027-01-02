import type { ContentDescriptor } from '@aiostreams/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { JellyfinRequestContext } from './context.js';

const fixture = vi.hoisted(() => {
  const itemId = 'a1'.repeat(16);
  const chosen = 'a6'.repeat(16);
  const extra = 'a6' + '8'.repeat(30);
  const legacyPointers = new Map<string, string>();
  const knownMode = new Map<string, boolean>();
  type ModeMemo = { itemId: string; psid: string; liveContent?: boolean };
  const modeKey = (memo: ModeMemo, scope: string) =>
    `${scope}|${memo.itemId}|${memo.psid}`;
  return {
    itemId,
    chosen,
    extra,
    legacyPointers,
    knownMode,
    work: vi.fn().mockResolvedValue(null),
    releaseCoordinate:
      vi.fn<() => { season: number; episode: number } | undefined>(),
    rememberMode: vi.fn(
      async (memo: ModeMemo, scope: string, live: boolean) => {
        knownMode.set(modeKey(memo, scope), live);
      }
    ),
    rememberedMode: vi.fn(
      async (memo: ModeMemo, scope: string) =>
        memo.liveContent ?? knownMode.get(modeKey(memo, scope))
    ),
    readLegacy: vi.fn(async () => undefined),
    writeMore: vi.fn(async () => {}),
    writeLegacy: vi.fn(async (memo: { sources: Array<{ msid: string }> }) => {
      for (const source of memo.sources)
        legacyPointers.set(source.msid, 'new legacy memo');
    }),
  };
});

vi.mock('@aiostreams/core', () => ({
  catalogWorkScope: () => 'fixture',
  catalogWorkFor: fixture.work,
  catalogSeasonLayoutFor: async () => undefined,
  catalogMemberReleaseCoordinate: fixture.releaseCoordinate,
  config: {
    jellyfin: { maxVersions: 1, maxAppVersions: 10 },
    bootstrap: { baseUrl: 'https://player.example.test' },
    userLimits: { timeouts: { maxTimeout: 1000 } },
  },
  constants: {
    EXTERNAL_STREAM_TYPE: 'external',
    INFO_STREAM_TYPE: 'info',
    LIVE_STREAM_TYPE: 'live',
    HTTP_STREAM_TYPE: 'http',
    SUBTITLES_RESOURCE: 'subtitles',
  },
  createLogger: () => ({ info: vi.fn(), debug: vi.fn() }),
  DistributedLock: {
    getInstance: () => ({
      async withLock(_id: string, action: () => Promise<void>) {
        await action();
        return { cached: false };
      },
    }),
  },
  requestLockType: () => 'fixture',
  encodeItemId: () => fixture.itemId,
  mediaSourceId: (_uuid: string, id: string) => id,
  isChannel: (
    type: string,
    meta: {
      behaviorHints?: { isLive: boolean };
      videos?: { startTime?: string }[];
    } | null
  ) =>
    type === 'tv' ||
    type === 'channel' ||
    meta?.behaviorHints?.isLive === true ||
    (!!meta?.videos?.length && meta.videos.every((v) => !!v.startTime)),
  hasProgrammeVideos: () => false,
  rememberShowEpisodes: vi.fn(),
  isPlayable: () => true,
  playableSources: (sources: unknown[]) => sources,
  FULL_SUPPORT: {},
  parseRuntimeMs: () => undefined,
  sourceIdentities: (_item: string, streams: unknown[]) =>
    streams.map((_, index) => (index ? fixture.extra : fixture.chosen)),
  canUseResolvedPublicHttpSource: () => true,
  sourceRecordFrom: (
    _uuid: string,
    id: string,
    source: {
      url: string;
      type: string;
      requestHeaders?: Record<string, string>;
      renewalAddonInstanceId?: string;
      filename?: string;
      size?: number;
      videoHash?: string;
    },
    _formatted: unknown,
    _label: unknown,
    _subtitles: unknown,
    live: boolean
  ) => ({
    msid: id,
    url: source.url,
    category: source.type,
    live,
    ...(source.renewalAddonInstanceId && {
      renewalAddonInstanceId: source.renewalAddonInstanceId,
      filename: source.filename,
      size: source.size,
      videoHash: source.videoHash,
      container: 'mp4',
      subtitles: [],
      requiresResponseHeaders: false,
      extension: { type: source.type, proxied: false },
    }),
    ...(source.requestHeaders && {
      needs: 'headers',
      requiresResponseHeaders: false,
      requestHeaders: source.requestHeaders,
      subtitles: [],
      extension: { type: source.type, proxied: false },
    }),
  }),
  labelFrom: () => 'Fixture',
  generateBingeGroup: () => undefined,
  newPlaySessionId: () => 'fixture-session',
  withLivePlaybackMode: (source: object, live: boolean) => ({
    ...source,
    live,
  }),
  resolveByItem: fixture.readLegacy,
  rememberPlaybackMode: fixture.rememberMode,
  rememberedPlaybackMode: fixture.rememberedMode,
  writeMoreSources: fixture.writeMore,
  writePlaybackMemo: fixture.writeLegacy,
}));

import { headerMediatedId } from './venaryo-native-policy.js';
import {
  getMeta,
  playTargetFor,
  readPlaybackMemo,
  renewVenaryoSource,
  resolvePlayback,
  resolveVenaryoLeadingSource,
  resolveVenaryoSource,
} from './resolve.js';

function context(hls = false, headers = false) {
  return {
    uuid: 'fixture-config',
    userId: 'fixture-viewer',
    encryptedPassword: 'synthetic-only',
    profile: { id: 'viewer' },
    scope: () => 'revision-bound-scope',
    metas: new Map(),
    userData: {},
    engine: async () => ({
      getMeta: async () => ({ data: null }),
      getStreamContext: () => undefined,
      getResources: () => [],
      getFailedAddons: () => [],
      getStreams: async () => ({
        data: {
          streams: [
            {
              url: hls
                ? 'https://fixture.example/show-a.m3u8?token=fixture'
                : 'https://fixture.example/show-a.mp4',
              addon: { name: 'Fixture' },
              type: hls ? 'live' : 'http',
            },
            {
              url: 'https://fixture.example/show-b.mp4',
              ...(headers && {
                requestHeaders: { Referer: 'https://fixture.example' },
              }),
              addon: { name: 'Fixture' },
              type: 'http',
            },
          ],
        },
      }),
    }),
  } as unknown as JellyfinRequestContext;
}

const movie = {
  k: 'movie',
  i: 'fixture-id',
  t: 'movie',
} as const satisfies ContentDescriptor;

beforeEach(() => {
  vi.clearAllMocks();
  fixture.legacyPointers.clear();
  fixture.knownMode.clear();
  fixture.legacyPointers.set(fixture.chosen, 'existing legacy memo');
  fixture.legacyPointers.set(fixture.extra, 'existing older legacy version');
});

describe('private Venaryo selected-source resolution', () => {
  it('resolves an exact extra version locally, leaving legacy pointers and caches untouched', async () => {
    expect(
      await resolveVenaryoSource(
        context(),
        movie,
        fixture.itemId,
        fixture.extra,
        new AbortController().signal
      )
    ).toMatchObject({
      msid: fixture.extra,
      url: 'https://fixture.example/show-b.mp4',
    });
    expect(fixture.legacyPointers.get(fixture.chosen)).toBe(
      'existing legacy memo'
    );
    expect(fixture.legacyPointers.get(fixture.extra)).toBe(
      'existing older legacy version'
    );
    expect(fixture.readLegacy).not.toHaveBeenCalled();
    expect(fixture.writeLegacy).not.toHaveBeenCalled();
    expect(fixture.writeMore).not.toHaveBeenCalled();
  });

  it('recomputes the mediated alias only from the authenticated viewer and never publishes a legacy pointer', async () => {
    const ctx = context(false, true);
    const id = headerMediatedId(ctx.userId, fixture.itemId, fixture.extra);
    expect(id).not.toBe(fixture.extra);
    expect(fixture.legacyPointers.has(id)).toBe(false);
    expect(
      await resolveVenaryoSource(
        ctx,
        movie,
        fixture.itemId,
        id,
        new AbortController().signal
      )
    ).toMatchObject({
      msid: fixture.extra,
      requestHeaders: { Referer: 'https://fixture.example' },
    });
    expect(
      await resolveVenaryoSource(
        { ...ctx, userId: 'other-viewer' },
        movie,
        fixture.itemId,
        id,
        new AbortController().signal
      )
    ).toBeUndefined();
    expect(
      await resolveVenaryoSource(
        context(),
        movie,
        fixture.itemId,
        id,
        new AbortController().signal
      )
    ).toBeUndefined();
    expect(fixture.legacyPointers.has(id)).toBe(false);
    expect(fixture.writeLegacy).not.toHaveBeenCalled();
    expect(fixture.writeMore).not.toHaveBeenCalled();
  });

  it('does not substitute a source or modify an existing legacy pointer when private selection is declined', async () => {
    expect(
      await resolveVenaryoSource(
        context(),
        movie,
        fixture.itemId,
        'unlisted-version',
        new AbortController().signal
      )
    ).toBeUndefined();
    expect(fixture.legacyPointers.get(fixture.chosen)).toBe(
      'existing legacy memo'
    );
    expect(fixture.legacyPointers.get(fixture.extra)).toBe(
      'existing older legacy version'
    );
    expect(fixture.readLegacy).not.toHaveBeenCalled();
    expect(fixture.writeLegacy).not.toHaveBeenCalled();
    expect(fixture.writeMore).not.toHaveBeenCalled();
  });

  it('retains transient discovery evidence even when addon errors are hidden', async () => {
    const ctx = context();
    ctx.userData.hideErrors = true;
    const engine = await ctx.engine();
    const response = await engine.getStreams(movie.i, movie.t);
    vi.spyOn(engine, 'getStreams').mockResolvedValue({
      ...response,
      retryableDiscovery: true,
    });
    ctx.engine = async () => engine;
    const memo = await resolvePlayback(ctx, movie, { force: true, all: true });
    expect(memo?.retryableDiscovery).toBe(true);
    expect(memo?.sources.map((s) => s.msid)).toEqual([fixture.chosen]);
  });

  it('refreshes exactly the selected provider through the full pipeline without publishing a replacement memo', async () => {
    const ctx = context();
    ctx.scope = () => 'renewal-fixture-scope';
    const engine = await ctx.engine();
    const original = {
      msid: fixture.chosen,
      url: 'https://fixture.example/file.mp4?ticket=old',
      renewalAddonInstanceId: 'provider-one',
      label: 'Fixture',
      container: 'mp4',
      filename: 'Fixture.mp4',
      size: 1000,
      videoHash: 'a'.repeat(16),
      live: false,
      requiresResponseHeaders: false,
      subtitles: [],
      extension: {
        type: 'http',
        proxied: false,
        name: 'Fixture',
        description: '',
        addon: 'Fixture',
        visualTags: [],
        audioTags: [],
        audioChannels: [],
        languages: [],
      },
    } as import('@aiostreams/core').MediaSourceRecord;
    const memo = {
      uuid: ctx.uuid,
      descriptor: movie,
      itemId: fixture.itemId,
      psid: 'old-session',
      type: 'movie',
      videoId: movie.i,
      sources: [original],
    } as import('@aiostreams/core').PlaybackMemo;
    const getStreams = vi.spyOn(engine, 'getStreams').mockResolvedValue({
      success: true,
      errors: [],
      data: {
        statistics: [],
        streams: [
          {
            ...original,
            url: 'https://fixture.example/file.mp4?ticket=new',
            type: 'http',
            addon: { name: 'Fixture' },
          },
        ],
      },
    } as never);
    ctx.engine = async () => engine;
    fixture.readLegacy.mockResolvedValueOnce(memo as never);
    expect(await renewVenaryoSource(ctx, memo, original)).toEqual({
      ...original,
      url: 'https://fixture.example/file.mp4?ticket=new',
    });
    expect(getStreams).toHaveBeenCalledExactlyOnceWith(
      movie.i,
      movie.t,
      false,
      { refreshAddonInstanceId: 'provider-one' }
    );
    expect(fixture.writeLegacy).not.toHaveBeenCalled();
    expect(fixture.writeMore).not.toHaveBeenCalled();
    expect(memo.sources[0].url).toContain('ticket=old');
  });

  it('bypasses the aggregate pipeline cache only for explicit refresh', async () => {
    for (const refresh of [false, true]) {
      const ctx = context();
      const engine = await ctx.engine();
      const getStreams = vi.spyOn(engine, 'getStreams');
      ctx.engine = async () => engine;
      await resolvePlayback(ctx, movie, { force: true, all: true, refresh });
      expect(getStreams).toHaveBeenCalledExactlyOnceWith(
        movie.i,
        movie.t,
        ...(refresh ? [false, { bypassPipelineCache: true }] : [])
      );
    }
  });

  it('returns the native first version with exactly one private resolve and no shared pointers', async () => {
    const ctx = context();
    const engine = await ctx.engine();
    const getStreams = vi.spyOn(engine, 'getStreams');
    ctx.engine = async () => engine;
    await expect(
      resolveVenaryoLeadingSource(
        ctx,
        movie,
        fixture.itemId,
        new AbortController().signal
      )
    ).resolves.toMatchObject({
      msid: fixture.chosen,
      url: 'https://fixture.example/show-a.mp4',
    });
    expect(getStreams).toHaveBeenCalledExactlyOnceWith(movie.i, movie.t);
    expect(fixture.readLegacy).not.toHaveBeenCalled();
    expect(fixture.writeLegacy).not.toHaveBeenCalled();
    expect(fixture.writeMore).not.toHaveBeenCalled();
  });

  describe('bounded on-demand automatic episode preparation', () => {
    const episode = {
      k: 'episode',
      t: 'series',
      i: 'show',
      v: 'show:1:2',
      s: 1,
      e: 2,
    } as const satisfies ContentDescriptor;
    const goodMeta = {
      id: 'show',
      type: 'series',
      videos: [{ id: episode.v }],
    };

    async function run(input: {
      descriptor?: typeof episode | (Omit<typeof episode, 't'> & { t: string });
      meta?: unknown;
      subtitles?: boolean;
    }) {
      const ctx = context();
      const engine = await ctx.engine();
      const getMeta = vi.spyOn(engine, 'getMeta').mockResolvedValue({
        data: Object.hasOwn(input, 'meta') ? input.meta : goodMeta,
      } as Awaited<ReturnType<typeof engine.getMeta>>);
      if (input.subtitles)
        vi.spyOn(engine, 'getResources').mockReturnValue([
          { name: 'subtitles', types: ['series'], idPrefixes: [episode.v] },
        ]);
      const getStreams = vi.spyOn(engine, 'getStreams');
      ctx.engine = async () => engine;
      const candidate = await resolveVenaryoLeadingSource(
        ctx,
        input.descriptor ?? episode,
        fixture.itemId,
        new AbortController().signal
      );
      expect(fixture.readLegacy).not.toHaveBeenCalled();
      expect(fixture.writeLegacy).not.toHaveBeenCalled();
      expect(fixture.writeMore).not.toHaveBeenCalled();
      return { candidate, getMeta, getStreams };
    }

    it('resolves only the exact video ID, once, retaining native order', async () => {
      const { candidate, getMeta, getStreams } = await run({});
      expect(candidate?.msid).toBe(fixture.chosen);
      expect(getMeta).toHaveBeenCalledExactlyOnceWith(episode.t, episode.i);
      expect(getStreams).toHaveBeenCalledExactlyOnceWith(episode.v, episode.t);
    });

    it.each([
      ['unavailable metadata', { meta: null }],
      [
        'missing episode',
        { meta: { ...goodMeta, videos: [{ id: 'show:1:3' }] } },
      ],
      [
        'live programme',
        { meta: { ...goodMeta, behaviorHints: { isLive: true } } },
      ],
      [
        'guide-based channel',
        {
          meta: {
            ...goodMeta,
            videos: [{ id: episode.v, startTime: '2020-01-01T00:00:00Z' }],
          },
        },
      ],
      ['channel-typed archive', { descriptor: { ...episode, t: 'channel' } }],
      ['late subtitles for this episode', { subtitles: true }],
    ] as const)(
      'keeps %s on the normal playback path',
      async (_case, input) => {
        const { candidate, getStreams } = await run(input);
        expect(candidate).toBeUndefined();
        expect(getStreams).not.toHaveBeenCalled();
      }
    );
  });

  it('keeps ordinary late subtitles when an active provider matches the resolved playback id', async () => {
    const ctx = context();
    const engine = await ctx.engine();
    const getStreams = vi.spyOn(engine, 'getStreams');
    vi.spyOn(engine, 'getMeta').mockResolvedValue({
      data: { behaviorHints: { defaultVideoId: 'alt-media:123' } },
    } as Awaited<ReturnType<typeof engine.getMeta>>);
    vi.spyOn(engine, 'getResources').mockReturnValue([
      { name: 'subtitles', types: ['movie'], idPrefixes: ['alt-media:'] },
    ]);
    ctx.engine = async () => engine;
    await expect(
      resolveVenaryoLeadingSource(
        ctx,
        movie,
        fixture.itemId,
        new AbortController().signal
      )
    ).resolves.toBeUndefined();
    expect(getStreams).not.toHaveBeenCalled();
    expect(fixture.writeLegacy).not.toHaveBeenCalled();
  });

  it('does not block a provider for a different resource type or playback-id prefix', async () => {
    const ctx = context();
    const engine = await ctx.engine();
    const getStreams = vi.spyOn(engine, 'getStreams');
    vi.spyOn(engine, 'getResources').mockReturnValue([
      { name: 'subtitles', types: ['series'], idPrefixes: ['fixture-'] },
      { name: 'subtitles', types: ['movie'], idPrefixes: ['unrelated:'] },
    ]);
    ctx.engine = async () => engine;
    await expect(
      resolveVenaryoLeadingSource(
        ctx,
        movie,
        fixture.itemId,
        new AbortController().signal
      )
    ).resolves.toMatchObject({ msid: fixture.chosen });
    expect(getStreams).toHaveBeenCalledOnce();
    expect(fixture.writeLegacy).not.toHaveBeenCalled();
  });

  it('does not assume missing subtitle capability from a failed unrestricted addon', async () => {
    const ctx = context();
    const engine = await ctx.engine();
    const getStreams = vi.spyOn(engine, 'getStreams');
    vi.spyOn(engine, 'getFailedAddons').mockReturnValue([
      { name: 'fixture-with-unavailable-manifest' },
    ] as ReturnType<typeof engine.getFailedAddons>);
    ctx.engine = async () => engine;
    await expect(
      resolveVenaryoLeadingSource(
        ctx,
        movie,
        fixture.itemId,
        new AbortController().signal
      )
    ).resolves.toBeUndefined();
    expect(getStreams).not.toHaveBeenCalled();
  });

  it.each([
    [
      'ordinary episode',
      {
        k: 'episode',
        i: 'fixture-id',
        t: 'series',
        v: 'episode-id',
        s: 1,
        e: 1,
      },
      false,
    ],
    [
      'archive episode',
      { k: 'episode', i: 'fixture-id', t: 'tv', v: 'catch-up-id', s: 1, e: 1 },
      false,
    ],
    ['collection child', { ...movie, p: 'parent-id' }, false],
    ['movie with metadata', movie, false],
    ['movie without metadata (provisional playback)', movie, true],
    ['TV channel', { ...movie, t: 'tv' }, true],
    ['explicit channel type', { ...movie, t: 'channel' }, true],
  ] as const)(
    'keeps live state distinct from the HLS category for %s',
    async (label, item, live) => {
      const ctx = context(true);
      if (label === 'movie with metadata')
        ctx.metas.set(
          `${movie.t}|${movie.i}`,
          Promise.resolve({ id: movie.i, type: movie.t })
        );
      if ('p' in item)
        ctx.metas.set(
          `${item.t}|${item.p}`,
          Promise.resolve({
            behaviorHints: { isLive: true },
          } as never)
        );
      await expect(
        resolveVenaryoSource(
          ctx,
          item,
          fixture.itemId,
          fixture.chosen,
          new AbortController().signal
        )
      ).resolves.toMatchObject({ category: 'live', live });
      expect(fixture.readLegacy).not.toHaveBeenCalled();
      expect(fixture.writeLegacy).not.toHaveBeenCalled();
      expect(fixture.rememberMode).not.toHaveBeenCalled();
      expect(fixture.rememberedMode).not.toHaveBeenCalled();
    }
  );

  it.each([
    [
      'ordinary episode',
      {
        k: 'episode',
        i: 'fixture-id',
        t: 'series',
        v: 'episode-id',
        s: 1,
        e: 1,
      },
      false,
    ],
    ['channel type', { ...movie, t: 'tv' }, true],
    ['movie without a channel hint', movie, false],
    ['movie with a channel hint', movie, true],
  ] as const)(
    'normalizes an old memo for %s without invalidating any pointer',
    async (label, descriptor, live) => {
      const legacyVersion = {
        msid: fixture.chosen,
        url: 'https://fixture.example/show.m3u8?token=example',
        live: true,
      };
      const oldMemo = {
        itemId: fixture.itemId,
        psid: 'legacy-session',
        descriptor,
        sources: [legacyVersion],
      };
      const ctx = context();
      ctx.scope = () => 'existing-session-scope';
      const engine = await ctx.engine();
      const getMeta = vi.spyOn(engine, 'getMeta');
      const getStreams = vi.spyOn(engine, 'getStreams');
      if (descriptor.t === 'movie')
        getMeta.mockResolvedValue({
          success: true,
          errors: [],
          data: {
            id: movie.i,
            type: movie.t,
            behaviorHints: { isLive: label === 'movie with a channel hint' },
          },
        });
      ctx.engine = async () => engine;
      fixture.readLegacy.mockResolvedValueOnce(oldMemo as never);

      await expect(
        readPlaybackMemo(ctx, fixture.itemId, 'existing-session-scope')
      ).resolves.toMatchObject({
        liveContent: live,
        itemId: fixture.itemId,
        psid: oldMemo.psid,
        sources: [{ ...legacyVersion, live }],
      });
      expect(legacyVersion.live).toBe(true);
      expect(fixture.readLegacy).toHaveBeenCalledExactlyOnceWith(
        ctx.uuid,
        'existing-session-scope',
        fixture.itemId
      );
      expect(fixture.writeLegacy).not.toHaveBeenCalled();
      expect(getStreams).not.toHaveBeenCalled();
      expect(getMeta).toHaveBeenCalledTimes(descriptor.t === 'movie' ? 1 : 0);
    }
  );

  it.each([
    ['channel hint', { behaviorHints: { isLive: true } }, true],
    [
      'program guide',
      {
        videos: [{ id: 'fixture-program', startTime: '2026-01-01T00:00:00Z' }],
      },
      true,
    ],
    ['on-demand title', { behaviorHints: { isLive: false } }, false],
  ] as const)(
    'preserves an ambiguous legacy memo during an outage, then resolves the %s',
    async (_scenario, meta, live) => {
      const oldMemo = {
        itemId: fixture.itemId,
        psid: 'legacy-session',
        descriptor: movie,
        sources: [
          {
            msid: fixture.chosen,
            url: 'https://fixture.example/video.m3u8',
            live: true,
          },
        ],
      };
      fixture.readLegacy.mockResolvedValueOnce(oldMemo as never);
      const duringOutage = context();
      const failedEngine = await duringOutage.engine();
      vi.spyOn(failedEngine, 'getMeta').mockRejectedValue(new Error('offline'));
      duringOutage.engine = async () => failedEngine;
      const undecided = await readPlaybackMemo(duringOutage, fixture.itemId);
      expect(undecided).toBe(oldMemo);
      expect(undecided?.liveContent).toBeUndefined();
      expect(undecided?.sources[0].live).toBe(true);

      fixture.readLegacy.mockResolvedValueOnce(oldMemo as never);
      const recovered = context();
      const engine = await recovered.engine();
      vi.spyOn(engine, 'getMeta').mockResolvedValue({
        success: true,
        errors: [],
        data: {
          id: movie.i,
          type: movie.t,
          ...('videos' in meta ? { videos: [...meta.videos] } : meta),
        },
      });
      const getStreams = vi.spyOn(engine, 'getStreams');
      recovered.engine = async () => engine;
      await expect(
        readPlaybackMemo(recovered, fixture.itemId)
      ).resolves.toMatchObject({
        psid: oldMemo.psid,
        liveContent: live,
        sources: [{ ...oldMemo.sources[0], live }],
      });
      expect(fixture.writeLegacy).not.toHaveBeenCalled();
      expect(getStreams).not.toHaveBeenCalled();
    }
  );

  it.each([
    ['confirmed channel', true, true],
    ['legacy channel', undefined, true],
    ['legacy on-demand item', undefined, false],
  ] as const)(
    'keeps the %s playback mode on a forced refresh until metadata returns',
    async (_label, previousMode, live) => {
      const previous = {
        itemId: fixture.itemId,
        psid: 'legacy-session',
        descriptor: movie,
        liveContent: previousMode,
        sources: [{ msid: fixture.chosen, live }],
      };
      fixture.readLegacy.mockResolvedValueOnce(previous as never);
      const duringOutage = context(true);
      const engine = await duringOutage.engine();
      const getMeta = vi
        .spyOn(engine, 'getMeta')
        .mockRejectedValue(new Error('offline'));
      const getStreams = vi.spyOn(engine, 'getStreams');
      duringOutage.engine = async () => engine;
      const refreshed = await resolvePlayback(duringOutage, movie, {
        force: true,
      });
      expect(refreshed?.liveContent).toBe(previousMode);
      expect(refreshed?.sources[0]).toMatchObject({
        msid: fixture.chosen,
        live,
      });
      expect(fixture.writeLegacy).toHaveBeenCalledOnce();
      expect(fixture.writeLegacy.mock.calls[0][0]).toBe(refreshed);
      expect(getMeta).toHaveBeenCalledOnce();
      expect(getStreams).toHaveBeenCalledOnce();

      vi.clearAllMocks();
      const recovered = context(true);
      const online = await recovered.engine();
      vi.spyOn(online, 'getMeta').mockResolvedValue({
        success: true,
        errors: [],
        data: { id: movie.i, type: movie.t, behaviorHints: { isLive: live } },
      });
      recovered.engine = async () => online;
      fixture.readLegacy.mockResolvedValueOnce(refreshed as never);
      const verified = await resolvePlayback(recovered, movie, { force: true });
      expect(verified?.liveContent).toBe(live);
      expect(verified?.sources[0]).toMatchObject({
        msid: fixture.chosen,
        live,
      });
    }
  );

  it('can reclassify a first forced refresh that ran without any channel metadata', async () => {
    const refreshed = await resolvePlayback(context(true), movie, {
      force: true,
    });
    expect(refreshed?.liveContent).toBeUndefined();
    expect(refreshed?.sources[0]).toMatchObject({ live: true });
    fixture.readLegacy.mockResolvedValueOnce(refreshed as never);
    const recovered = context(true);
    recovered.metas.set(
      `${movie.t}|${movie.i}`,
      Promise.resolve({ id: movie.i, type: movie.t })
    );
    await expect(
      readPlaybackMemo(recovered, fixture.itemId)
    ).resolves.toMatchObject({
      liveContent: false,
      sources: [{ live: false }],
    });
  });

  it('does not revert to live after a recovered read confirms a VOD and metadata drops again', async () => {
    const first = await resolvePlayback(context(true), movie, { force: true });
    expect(first?.liveContent).toBeUndefined();
    expect(first?.sources[0]).toMatchObject({
      msid: fixture.chosen,
      live: true,
    });

    vi.clearAllMocks();
    fixture.readLegacy.mockResolvedValueOnce(first as never);
    const recovered = context(true);
    recovered.metas.set(
      `${movie.t}|${movie.i}`,
      Promise.resolve({ id: movie.i, type: movie.t })
    );
    await expect(
      readPlaybackMemo(recovered, fixture.itemId)
    ).resolves.toMatchObject({
      createdAt: first?.createdAt,
      psid: first?.psid,
      liveContent: false,
      sources: [{ msid: fixture.chosen, live: false }],
    });
    expect(fixture.rememberMode).toHaveBeenCalledExactlyOnceWith(
      first,
      recovered.scope(),
      false
    );
    expect(fixture.writeLegacy).not.toHaveBeenCalled();
    expect(first?.liveContent).toBeUndefined();

    fixture.readLegacy.mockResolvedValueOnce(first as never);
    const renewed = await resolvePlayback(context(true), movie, {
      force: true,
    });
    expect(renewed?.liveContent).toBe(false);
    expect(renewed?.sources[0]).toMatchObject({
      msid: fixture.chosen,
      live: false,
    });
  });

  it('does not derive old-session evidence from the current configuration', async () => {
    const priorScope = 'previous-variant';
    const previous = {
      itemId: fixture.itemId,
      psid: 'old-variant-session',
      descriptor: movie,
      sources: [{ msid: fixture.chosen, live: true }],
    };
    const current = context();
    const engine = await current.engine();
    const getMeta = vi.spyOn(engine, 'getMeta').mockResolvedValue({
      success: true,
      errors: [],
      data: { id: movie.i, type: movie.t },
    });
    current.engine = async () => engine;
    fixture.readLegacy.mockResolvedValueOnce(previous as never);

    await expect(
      readPlaybackMemo(current, fixture.itemId, priorScope)
    ).resolves.toBe(previous);
    expect(getMeta).not.toHaveBeenCalled();
    expect(fixture.rememberMode).not.toHaveBeenCalled();

    // Evidence already established in the old scope remains safe to reuse.
    await fixture.rememberMode(previous, priorScope, false);
    fixture.rememberMode.mockClear();
    fixture.readLegacy.mockResolvedValueOnce(previous as never);
    await expect(
      readPlaybackMemo(current, fixture.itemId, priorScope)
    ).resolves.toMatchObject({
      psid: previous.psid,
      liveContent: false,
      sources: [{ live: false }],
    });
    expect(getMeta).not.toHaveBeenCalled();
    expect(fixture.rememberMode).not.toHaveBeenCalled();
  });

  it('keeps subtitle enrichment written during a refresh that lacks metadata', async () => {
    const ctx = context(true);
    const engine = await ctx.engine();
    const fetchStreams = engine.getStreams.bind(engine);
    const track = {
      id: 'fixture-track',
      lang: 'pt',
      url: 'https://fixture.example/sub.vtt',
      source: 'addon',
    };
    let shared = {
      liveContent: false,
      sources: [
        {
          msid: fixture.chosen,
          subtitlesEnriched: false,
          subtitles: [] as (typeof track)[],
        },
      ],
    };
    fixture.readLegacy
      .mockImplementationOnce(async () => shared as never)
      .mockImplementationOnce(async () => shared as never);
    vi.spyOn(engine, 'getStreams').mockImplementationOnce(async (...args) => {
      // Simulate enrichment committed by another request after the first read.
      expect(fixture.readLegacy).toHaveBeenCalledOnce();
      shared = {
        ...shared,
        sources: [
          { msid: fixture.chosen, subtitlesEnriched: true, subtitles: [track] },
        ],
      };
      return fetchStreams(...args);
    });
    ctx.engine = async () => engine;

    const refreshed = await resolvePlayback(ctx, movie, { force: true });
    expect(fixture.readLegacy).toHaveBeenCalledTimes(2);
    expect(refreshed?.sources[0]).toMatchObject({
      live: false,
      subtitlesEnriched: true,
      subtitles: [track],
    });
    expect(fixture.writeLegacy).toHaveBeenCalledExactlyOnceWith(
      refreshed,
      ctx.scope(),
      ctx.profile.id
    );
  });

  it('applies evidence confirmed while a refresh is waiting for streams, including extra versions', async () => {
    const oldMemo = {
      itemId: fixture.itemId,
      psid: 'previous-session',
      descriptor: movie,
      sources: [{ msid: fixture.chosen, live: true }],
    };
    for (let read = 0; read < 4; read++)
      fixture.readLegacy.mockResolvedValueOnce(oldMemo as never);

    const duringOutage = context(true);
    const engine = await duringOutage.engine();
    const originalStreams = engine.getStreams.bind(engine);
    const fetching = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    vi.spyOn(engine, 'getStreams').mockImplementationOnce(async (...args) => {
      fetching.resolve();
      await release.promise;
      const streams = await originalStreams(...args);
      const extra = streams.data?.streams?.[1];
      if (!extra) throw new Error('missing overflow fixture');
      extra.type = 'live';
      return streams;
    });
    duringOutage.engine = async () => engine;
    const refreshing = resolvePlayback(duringOutage, movie, {
      force: true,
      all: true,
    });

    await fetching.promise;
    try {
      const recovered = context();
      recovered.metas.set(
        `${movie.t}|${movie.i}`,
        Promise.resolve({ id: movie.i, type: movie.t })
      );
      await expect(
        readPlaybackMemo(recovered, fixture.itemId)
      ).resolves.toMatchObject({
        psid: oldMemo.psid,
        liveContent: false,
        sources: [{ live: false }],
      });
      expect(fixture.writeLegacy).not.toHaveBeenCalled();
    } finally {
      release.resolve();
    }

    await expect(refreshing).resolves.toMatchObject({
      liveContent: false,
      sources: [{ msid: fixture.chosen, live: false }],
    });
    expect(fixture.writeMore).toHaveBeenCalledExactlyOnceWith(
      'fixture-session',
      [expect.objectContaining({ msid: fixture.extra, live: false })]
    );
  });

  it('still publishes through the unchanged ordinary legacy resolver', async () => {
    const ctx = context();
    ctx.metas.set(
      `${movie.t}|${movie.i}`,
      Promise.resolve({ id: movie.i, type: movie.t })
    );
    await resolvePlayback(ctx, movie, { force: true, all: true });
    expect(fixture.readLegacy).toHaveBeenCalledOnce();
    expect(fixture.writeLegacy).toHaveBeenCalledOnce();
    expect(fixture.writeMore).toHaveBeenCalledOnce();
    expect(fixture.legacyPointers.get(fixture.chosen)).toBe('new legacy memo');
  });
});

it('keeps an old dubbed S01 link playable as S02 and routes both editions without touching the original S01', async () => {
  const ctx = context();
  const primary = { type: 'series', id: 'tt12345', numbering: 'show' };
  const dub = {
    type: 'anime',
    id: 'mal:22',
    numbering: 'entry',
    season: 2,
    firstEpisode: 1,
  };
  fixture.work.mockResolvedValueOnce({
    key: 'series:tt12345',
    primary,
    members: [primary, dub],
  });
  const engine = await ctx.engine();
  const read = vi.fn(async (type: string, id: string) => ({
    data: {
      type,
      id,
      name: 'Ao no Hako',
      videos:
        id === primary.id
          ? [
              { id: 'old', season: 1, episode: 12 },
              { id: 'sub', season: 2, episode: 12 },
            ]
          : [{ id: 'dub', season: 1, episode: 12 }],
    },
  }));
  ctx.engine = async () => Object.assign(engine, { getMeta: read });
  const meta = await getMeta(ctx, dub.type, dub.id);
  expect(meta?.id).toBe(primary.id);
  expect(meta?.videos?.map((v) => [v.season, v.episode])).toEqual([
    [1, 12],
    [2, 12],
  ]);
  const target = await playTargetFor(ctx, {
    k: 'episode',
    t: dub.type,
    i: dub.id,
    s: 1,
    e: 12,
    v: 'dub',
  });
  expect(target?.videoId).toBe('dub');
  expect(target?.catalogTargets?.map((t) => t.videoId)).toEqual(['sub', 'dub']);
  expect(read).toHaveBeenCalledTimes(2);
});

it('does not fall back to a raw ID when a projected catalog contradicts the saved episode', async () => {
  const ctx = context();
  const root = { type: 'series', id: 'tt12345', numbering: 'show' };
  const entry = {
    type: 'anime',
    id: 'mal:22',
    numbering: 'entry',
    season: 2,
    firstEpisode: 1,
  };
  fixture.work.mockResolvedValueOnce({
    key: 'series:tt12345',
    primary: root,
    members: [root, entry],
  });
  const engine = await ctx.engine();
  const read = vi.fn(async (type: string, id: string) => ({
    data: {
      type,
      id,
      name: 'Same show',
      videos: [{ id: 'reused', season: 1, episode: 7 }],
    },
  }));
  ctx.engine = async () => Object.assign(engine, { getMeta: read });
  const d = {
    k: 'episode' as const,
    t: entry.type,
    i: entry.id,
    s: 1,
    e: 7,
    v: 'reused',
  };
  await expect(playTargetFor(ctx, d)).resolves.toBeNull();
  await expect(playTargetFor(ctx, { ...d, s: 2, e: 99 })).resolves.toBeNull();
  await expect(playTargetFor(ctx, { ...d, s: 2 })).resolves.toMatchObject({
    videoId: 'reused',
  });
  expect(read).toHaveBeenCalledTimes(2);
});

it('does not re-open a video that a single-episode work member had to exclude', async () => {
  const ctx = context();
  const root = { type: 'series', id: 'tt12345', numbering: 'show' };
  const entry = {
    type: 'series',
    id: 'zeusanime2:fixture',
    numbering: 'entry',
    season: 2,
    firstEpisode: 1,
  };
  fixture.work.mockResolvedValueOnce({
    key: 'series:tt12345',
    primary: root,
    members: [root, entry],
  });
  fixture.releaseCoordinate.mockReturnValueOnce({ season: 2, episode: 7 });
  const engine = await ctx.engine();
  ctx.engine = async () =>
    Object.assign(engine, {
      getMeta: async (type: string, id: string) => ({
        data: {
          type,
          id,
          name: 'Fixture',
          videos:
            id === entry.id ? [{ id: 'wrong', season: 1, episode: 8 }] : [],
        },
      }),
    });
  await expect(
    playTargetFor(ctx, {
      k: 'episode',
      t: entry.type,
      i: entry.id,
      s: 1,
      e: 8,
      v: 'wrong',
    })
  ).resolves.toBeNull();
});

describe('verification of episode-scoped release metadata across fetch fallbacks', () => {
  const release = {
    type: 'series',
    id: 'zeusanime2:fixture-single',
    numbering: 'entry',
    season: 1,
    firstEpisode: 1,
  };
  const publicSeries = { type: 'series', id: 'tt12345', numbering: 'show' };
  const d = {
    k: 'episode' as const,
    t: release.type,
    i: release.id,
    s: 1,
    e: 7,
    v: 'correct',
  };
  const videos = [
    { id: 'correct', season: 1, episode: 7 },
    { id: 'wrong', season: 1, episode: 8 },
  ];

  it('composes even a verified singleton release in the first season', async () => {
    const ctx = context();
    fixture.work.mockResolvedValueOnce({
      key: 'series:tt12345',
      primary: release,
      members: [release],
    });
    fixture.releaseCoordinate.mockReturnValueOnce({ season: 1, episode: 7 });
    const engine = await ctx.engine();
    const read = vi.fn(async () => ({
      data: { type: release.type, id: release.id, name: 'Fixture', videos },
    }));
    ctx.engine = async () => Object.assign(engine, { getMeta: read });
    expect(
      (await getMeta(ctx, release.type, release.id))?.videos?.map((v) => v.id)
    ).toEqual(['correct']);
    await expect(playTargetFor(ctx, d)).resolves.toMatchObject({
      videoId: 'correct',
      catalogTargets: [{ type: 'series', videoId: 'correct' }],
    });
    await expect(
      playTargetFor(ctx, { ...d, v: 'wrong', e: 8 })
    ).resolves.toBeNull();
    expect(read).toHaveBeenCalledTimes(1);
    expect(videos).toHaveLength(2);
  });

  it.each(['wrong-title', 'unavailable', 'collection'])(
    'never restores untrusted raw metadata for a known release when composition failed: %s',
    async (mode) => {
      const ctx = context();
      fixture.work.mockResolvedValueOnce({
        key: 'series:tt12345',
        primary: publicSeries,
        members: [publicSeries, release],
      });
      const engine = await ctx.engine();
      const read = vi.fn(async (type: string, id: string) => ({
        data:
          id !== release.id || mode === 'unavailable'
            ? null
            : {
                type,
                id: mode === 'wrong-title' ? 'unrelated' : id,
                name: 'Fixture',
                videos,
                ...(mode === 'collection' && { collection: true }),
              },
      }));
      ctx.engine = async () => Object.assign(engine, { getMeta: read });
      const result = await playTargetFor(ctx, d); // Direct saved link, before a catalog listing.
      expect(await getMeta(ctx, release.type, release.id)).toBeNull();
      expect(result).toBeNull();
      await expect(
        playTargetFor(ctx, { ...d, v: 'wrong', e: 8 })
      ).resolves.toBeNull();
      expect(read).toHaveBeenCalledTimes(2);
    }
  );

  it('accepts a legit direct legacy link and verified alternative even if the release grid is partial', async () => {
    const ctx = context();
    const alternate = { ...release, id: 'zeusanime2:fixture-alt' };
    fixture.work.mockResolvedValueOnce({
      key: 'series:tt12345',
      primary: publicSeries,
      members: [publicSeries, release, alternate],
    });
    fixture.releaseCoordinate
      .mockReturnValueOnce({ season: 1, episode: 7 })
      .mockReturnValueOnce({ season: 1, episode: 7 });
    const engine = await ctx.engine();
    ctx.engine = async () =>
      Object.assign(engine, {
        getMeta: async (type: string, id: string) => ({
          data:
            id === publicSeries.id
              ? null
              : {
                  type,
                  id,
                  name: 'Fixture',
                  videos:
                    id === release.id
                      ? [videos[0]]
                      : [{ id: 'alt', season: 1, episode: 7 }],
                },
        }),
      });
    expect(
      (await getMeta(ctx, release.type, release.id))?.videos?.map((v) => v.id)
    ).toEqual(['correct']);
    await expect(playTargetFor(ctx, d)).resolves.toMatchObject({
      videoId: 'correct',
      catalogTargets: [{ videoId: 'correct' }, { videoId: 'alt' }],
    });
    await expect(playTargetFor(ctx, { ...d, v: 'alt' })).resolves.toMatchObject(
      {
        videoId: 'alt',
        catalogTargets: [{ videoId: 'correct' }, { videoId: 'alt' }],
      }
    );
  });

  it.each(['zeusanime2:unproved', 'provider:unproved'])(
    'does not change fallback policy for unproved opaque descriptors: %s',
    async (id) => {
      const ctx = context();
      fixture.work.mockResolvedValueOnce(null);
      const engine = await ctx.engine();
      ctx.engine = async () =>
        Object.assign(engine, { getMeta: async () => ({ data: null }) });
      expect(await getMeta(ctx, 'series', id)).toBeNull();
      await expect(playTargetFor(ctx, { ...d, i: id })).resolves.toMatchObject({
        type: 'series',
        videoId: 'correct',
      });
    }
  );
});
