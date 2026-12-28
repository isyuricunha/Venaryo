import express from 'express';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { MediaSourceRecord } from '@aiostreams/core';
import { downloadHeaderScope } from './venaryo-download-header-scope.js';

const fixture = vi.hoisted(() => {
  const item = 'ab'.repeat(16);
  const plain = '11'.repeat(16);
  const protectedId = '22'.repeat(16);
  const invalid = '33'.repeat(16);
  const base = {
    label: 'Synthetic',
    container: 'mp4',
    live: false,
    requiresResponseHeaders: false,
    subtitles: [],
    extension: { type: 'http', proxied: false, addon: 'Fixture' },
  };
  const records = [
    {
      ...base,
      msid: protectedId,
      needs: 'headers',
      durationMs: 300_000,
      verifiedDurationMs: 300_000,
      url: 'https://provider.example.test/media?token=fixture-private',
      requestHeaders: { Authorization: 'Bearer fixture-private' },
    },
    {
      ...base,
      msid: plain,
      url: 'https://provider.example.test/plain.mp4',
    },
    {
      ...base,
      msid: invalid,
      needs: 'headers',
      url: 'https://provider.example.test/invalid.mp4',
      requestHeaders: { Host: 'internal' },
    },
  ];
  const ctx = {
    uuid: 'fixture-config',
    userId: 'viewer-one',
    apiKey: null,
    token: 'fixture-viewer-token',
    profile: { id: 'viewer' },
    client: { name: 'AIOStreams Web' },
    baseUrl: 'https://player.example.test',
    scope: () => 'a1'.repeat(32),
    configurationRevision: 'fixture-revision',
    userData: {},
  };
  return {
    item,
    plain,
    protectedId,
    invalid,
    records,
    ctx,
    descriptor: { k: 'movie', i: 'fixture', t: 'movie' },
    memo: {
      itemId: item,
      sources: records,
      more: undefined as number | undefined,
      runtimeMs: 300_000,
      uuid: 'fixture-config',
      encryptedPassword: 'fixture-only',
      psid: 'fixture-session',
      retryableDiscovery: true,
      createdAt: Date.now(),
    },
    writeMemo: vi.fn(
      async (
        ..._args: Parameters<
          typeof import('@aiostreams/core').writePlaybackMemo
        >
      ) => {}
    ),
    downloadLog: vi.fn(),
    writeSession: vi.fn(async () => {}),
    enrich: vi.fn(async () => {}),
    renew: vi.fn(async (): Promise<unknown> => undefined),
    probe: vi.fn(async () => {}),
  };
});

vi.mock('@aiostreams/core', async () => {
  vi.stubEnv('BASE_URL', 'https://player.example.test');
  vi.stubEnv('SECRET_KEY', '4'.repeat(64));
  vi.stubEnv('REDIS_URI', '');
  // Load the same compiled ESM graph as the server, with Node's resolver;
  // the test runner's workspace transform changes its circular import order.
  const { createRequire } = await import('node:module');
  const actual = createRequire(import.meta.url)(
    '../../../../core/dist/index.js'
  ) as typeof import('@aiostreams/core');
  fixture.writeMemo.mockImplementation(actual.writePlaybackMemo);
  return {
    ...actual,
    config: {
      bootstrap: {
        baseUrl: 'https://player.example.test',
        secretKey: 'synthetic-download-projection-key',
      },
      mail: { inheritFromUuid: '' },
      jellyfin: {
        deniedViewers: [],
        maintenance: false,
        segments: { enabled: false },
      },
    },
    createLogger: () => ({
      info: fixture.downloadLog,
      debug: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    }),
    encodeItemId: () => fixture.item,
    isMemoFresh: () => true,
    resolveByMediaSource: async (id: string) =>
      id === fixture.item || fixture.records.some((s) => s.msid === id)
        ? {
            uuid: fixture.ctx.uuid,
            itemId: fixture.item,
            encryptedPassword: 'fixture',
            profile: 'viewer',
          }
        : undefined,
    resolveByPlaySession: async () => undefined,
    resolveByClient: async () => undefined,
    writeClientSession: fixture.writeSession,
    writePlaybackMemo: fixture.writeMemo,
  };
});
vi.mock('./context.js', () => ({
  ANDROID_PLAYER_CLIENT: 'fixture-android',
  jfOptional: (handler: unknown) => handler,
  param: (req: express.Request, name: string) => String(req.params[name] ?? ''),
  qs: (req: express.Request, name: string) => req.query[name],
  bodyOf: (req: express.Request) => req.body ?? {},
  bodyField: (req: express.Request, name: string) => req.body?.[name],
  contextFromCredentials: async () => fixture.ctx,
}));
// Keep the real projection (items.ts and core/buildMediaSource), but
// isolate metadata, preferences and source discovery from the network.
vi.mock('./items.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./items.js')>();
  const { trackPreferencesFrom } = await import('@aiostreams/core');
  return {
    ...actual,
    decodeForRequest: async (_ctx: unknown, id: string) =>
      id === fixture.item
        ? { kind: 'descriptor', descriptor: fixture.descriptor }
        : undefined,
    trackPreferences: async () => trackPreferencesFrom(undefined),
    placeholderSources: () => [],
  };
});
vi.mock('../../middlewares/ratelimit.js', () => ({
  stremioStreamRateLimiter: { tryConsume: async () => true },
}));
vi.mock('./preferences.js', () => ({
  storedPreferences: async () => undefined,
}));
vi.mock('./resolve.js', () => ({
  readPlaybackMemo: async (_ctx: unknown, _item: string, scope?: string) =>
    scope === undefined || scope === fixture.ctx.scope()
      ? fixture.memo
      : undefined,
  resolvePlayback: async (
    _ctx: unknown,
    _descriptor: unknown,
    opts?: { observeDiscovery?: (p: object) => void }
  ) => {
    opts?.observeDiscovery?.({ phase: 'fetching', completed: 0, total: 2 });
    await new Promise((resolve) => setTimeout(resolve, 20));
    opts?.observeDiscovery?.({ phase: 'processing', completed: 1, total: 2 });
    return fixture.memo;
  },
  renewVenaryoSource: fixture.renew,
  maxVersionsFor: () => 10,
  enrichSourceSubtitles: fixture.enrich,
  applyProbedMediaInfo: fixture.probe,
}));
vi.mock('./venaryo-native.js', () => ({
  advertisesVenaryoPlayback: (req: express.Request) =>
    !!req.jf && req.get('X-Fixture-Mediated') === 'true',
}));
vi.mock('./venaryo-playback-log-runtime.js', () => ({
  playbackLogs: {
    attempt: () => () => {},
    plan: () => undefined,
    redirected: () => {},
  },
}));

import router from './playback.js';
import {
  closeDb,
  initDb,
  initialiseConfig,
  writeMoreSources,
  resolveByItem,
} from '@aiostreams/core';

let testDir: string;
beforeAll(async () => {
  testDir = await mkdtemp(join(tmpdir(), 'venaryo-header-listing-'));
  await initDb('sqlite://' + join(testDir, 'fixture.db'));
  await initialiseConfig();
});
afterAll(async () => {
  try {
    await closeDb();
  } finally {
    if (testDir) await rm(testDir, { recursive: true, force: true });
    vi.unstubAllEnvs();
  }
});
import { headerMediatedId } from './venaryo-native-policy.js';

describe('mediated-only browser listing and legacy delivery boundary', () => {
  it('redacts provider credentials, orders native first, and never makes a mediated ID a legacy redirect', async () => {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      if (req.get('X-Fixture-Viewer'))
        req.jf = {
          ...fixture.ctx,
          userId: req.get('X-Fixture-Viewer'),
        } as typeof req.jf;
      next();
    });
    app.use(router);
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const root = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
    const viewer = {
      'Content-Type': 'application/json',
      'X-Fixture-Viewer': 'viewer-one',
      'X-Fixture-Mediated': 'true',
    };
    const post = (body: object, headers: Record<string, string> = viewer) =>
      fetch(root + '/Items/' + fixture.item + '/PlaybackInfo', {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
      }).then(async (r) => {
        expect(r.ok).toBe(true);
        return (await r.json()) as { MediaSources: Array<{ Id: string }> };
      });
    try {
      const alias = headerMediatedId(
        fixture.ctx.userId,
        fixture.item,
        fixture.protectedId
      );
      const body = { AllVersions: true, VenaryoMediatedHeaders: true };
      const listed = await post(body);
      expect(listed).not.toHaveProperty('VenaryoDiscoveryRetryable');
      const progressBody = {
        ...body,
        Refresh: true,
        VenaryoDiscoveryProgress: true,
      };
      const streamed = await fetch(
        root + '/Items/' + fixture.item + '/PlaybackInfo',
        {
          method: 'POST',
          headers: viewer,
          body: JSON.stringify(progressBody),
        }
      );
      expect(streamed.headers.get('content-type')).toContain(
        'application/x-ndjson'
      );
      const frames = (await streamed.text())
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line));
      expect(frames.slice(0, -1)).toEqual([
        { type: 'progress', phase: 'fetching', completed: 0, total: 2 },
        { type: 'progress', phase: 'processing', completed: 1, total: 2 },
      ]);
      expect(frames.at(-1)).toEqual({ type: 'result', data: listed });
      expect(JSON.stringify(frames)).not.toContain('fixture-private');
      for (const [b, h] of [
        [{ ...progressBody, IsPlayback: true }, viewer],
        [{ ...progressBody, MediaSourceId: fixture.plain }, viewer],
        [progressBody, { ...viewer, 'X-AIOStreams-Purpose': 'download' }],
        [progressBody, { 'Content-Type': 'application/json' }],
        [{ ...body, Refresh: true }, viewer],
      ] as const) {
        expect(await post(b, h)).toHaveProperty('MediaSources');
      }

      const discovery = { ...body, VenaryoDiscoveryStatus: true };
      expect(await post(discovery)).toMatchObject({
        VenaryoDiscoveryRetryable: true,
      });
      for (const [requestBody, headers] of [
        [discovery, { 'Content-Type': 'application/json' }],
        [{ ...discovery, MediaSourceId: fixture.plain }, viewer],
        [{ ...discovery, IsPlayback: true }, viewer],
        [discovery, { ...viewer, 'X-AIOStreams-Purpose': 'download' }],
      ] as const) {
        expect(await post(requestBody, headers)).not.toHaveProperty(
          'VenaryoDiscoveryRetryable'
        );
      }
      expect(listed.MediaSources.map((s: { Id: string }) => s.Id)).toEqual([
        fixture.item,
        alias,
      ]);
      expect(listed.MediaSources[1]).toMatchObject({
        Id: alias,
        ETag: alias,
        Path: '',
        RunTimeTicks: 300 * 10_000_000,
        VenaryoSourceRuntimeVerified: true,
        RequiredHttpHeaders: {},
        VenaryoRequiresMediation: true,
        aiostreams: { id: alias },
      });
      expect(JSON.stringify(listed)).not.toContain('fixture-private');
      expect(JSON.stringify(listed)).not.toContain(fixture.protectedId);
      expect(fixture.records.some((r) => r.msid === alias)).toBe(false);

      fixture.probe.mockClear();
      fixture.enrich.mockClear();
      const named = await post({ ...body, MediaSourceId: alias });
      expect(named.MediaSources.map((s: { Id: string }) => s.Id)).toEqual([
        alias,
      ]);
      expect(fixture.writeMemo).not.toHaveBeenCalled();
      expect(fixture.probe).not.toHaveBeenCalled();
      expect(fixture.enrich).not.toHaveBeenCalled();

      for (const headers of [{}, viewer]) {
        for (const path of [
          '/Videos/' + fixture.item + '/stream?MediaSourceId=' + alias,
          '/Items/' + fixture.item + '/Download?MediaSourceId=' + alias,
          '/Videos/' + alias + '/stream',
        ]) {
          const response = await fetch(root + path, {
            headers,
            redirect: 'manual',
          });
          expect(response.status).toBe(404);
          expect(response.headers.get('location')).toBeNull();
          await response.body?.cancel();
        }
      }
      const anonymous = await post(body, {
        'Content-Type': 'application/json',
      });
      expect(anonymous.MediaSources.map((s: { Id: string }) => s.Id)).toEqual([
        fixture.item,
      ]);
      const other = await post(
        { ...body, MediaSourceId: alias },
        { ...viewer, 'X-Fixture-Viewer': 'viewer-two' }
      );
      expect(
        other.MediaSources.some((s: { Id: string }) => s.Id === alias)
      ).toBe(false);
      const renewBody = {
        ...body,
        MediaSourceId: fixture.plain,
        VenaryoRenewSource: true,
        SkipSubtitles: true,
      };
      fixture.renew.mockResolvedValueOnce({
        ...fixture.records[1],
        url: 'https://provider.example.test/plain.mp4?ticket=fresh',
      });
      const renewed = await post(renewBody);
      expect(renewed).toHaveProperty('VenaryoSourceRenewed', true);
      expect(renewed.MediaSources).toEqual([
        expect.objectContaining({
          Id: fixture.plain,
          Path: 'https://provider.example.test/plain.mp4?ticket=fresh',
        }),
      ]);
      expect(fixture.renew).toHaveBeenCalledTimes(1);
      for (const [b, h] of [
        [renewBody, { 'Content-Type': 'application/json' }],
        [renewBody, { ...viewer, 'X-AIOStreams-Purpose': 'download' }],
        [{ ...renewBody, MediaSourceId: alias }, viewer],
        [{ ...renewBody, SkipSubtitles: false }, viewer],
        [{ ...body, VenaryoRenewSource: true, SkipSubtitles: true }, viewer],
      ] as const)
        await post(b, h);
      expect(fixture.renew).toHaveBeenCalledTimes(1);
      const declined = await post(renewBody);
      expect(declined).not.toHaveProperty('VenaryoSourceRenewed');
      const legacy = await post(
        { ...body, EnableRequiredHttpHeaders: true },
        { ...viewer, 'X-Fixture-Mediated': 'false' }
      );
      expect(legacy.MediaSources[0]).toMatchObject({
        Id: fixture.item,
        ETag: fixture.protectedId,
        RunTimeTicks: 300 * 10_000_000,
        RequiredHttpHeaders: { Authorization: 'Bearer fixture-private' },
      });
      expect(legacy.MediaSources[0]).not.toHaveProperty(
        'VenaryoSourceRuntimeVerified'
      );
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe('download listing and authenticated resolver handoff', () => {
  it('attests only the selected provider origin and header set on an authenticated opt-in download', async () => {
    const protectedSource = fixture.records[0] as unknown as MediaSourceRecord;
    const headers = {
      Authorization: 'fixture auth',
      Cookie: 'fixture=cookie',
      'X-Fixture-Key': 'secret-only-fixture',
    };
    const vector = {
      ...protectedSource,
      url: 'https://example.test/media',
      requestHeaders: headers,
    };
    const scope = downloadHeaderScope(vector);
    expect(scope).toBe(
      'db0abbcb15fe86f1f0360449a03450ce389e628f0dae3666b18d9736687fcf18'
    );
    expect(
      downloadHeaderScope({ ...vector, url: 'https://other.test/media' })
    ).not.toBe(scope);
    expect(
      downloadHeaderScope({ ...vector, url: 'https://example.test:8443/media' })
    ).not.toBe(scope);
    expect(
      downloadHeaderScope({ ...vector, url: 'http://example.test/media' })
    ).not.toBe(scope);
    expect(
      downloadHeaderScope({
        ...vector,
        requestHeaders: { ...headers, authorization: 'duplicate' },
      })
    ).toBeUndefined();
    expect(
      downloadHeaderScope({ ...vector, requestHeaders: { Host: 'bad' } })
    ).toBeUndefined();
    expect(
      downloadHeaderScope({
        ...vector,
        requestHeaders: { Authorization: 'different' },
      })
    ).not.toBe(scope);
    const app = express();
    app.use((req, _res, next) => {
      const viewer = req.get('X-Fixture-Viewer');
      if (viewer) req.jf = { ...fixture.ctx, userId: viewer } as typeof req.jf;
      next();
    });
    app.use(router);
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const root = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
    const path = '/Items/' + fixture.item + '/Download?MediaSourceId=';
    const auth = { 'X-Fixture-Viewer': 'viewer-one' };
    const opt = { 'X-Venaryo-Download-Header-Scope': '1' };
    try {
      const go = async (
        url: string,
        h: Record<string, string>,
        expected?: string
      ) => {
        const r = await fetch(root + url, { headers: h, redirect: 'manual' });
        expect(r.status).toBe(302);
        expect(r.headers.get('x-venaryo-download-header-scope')).toBe(
          expected ?? null
        );
        await r.body?.cancel();
      };
      await go(
        path + fixture.protectedId,
        { ...auth, ...opt },
        downloadHeaderScope(protectedSource)
      );
      await go(path + fixture.protectedId, auth);
      await go(path + fixture.protectedId, opt);
      await go(path + fixture.invalid, { ...auth, ...opt });
      await go(path + fixture.plain, { ...auth, ...opt });
      await go(
        '/Videos/' +
          fixture.item +
          '/stream?MediaSourceId=' +
          fixture.protectedId,
        { ...auth, ...opt }
      );
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('projects and downloads the exact first protected version, while legacy IDs keep their item alias', async () => {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      const viewer = req.get('X-Fixture-Viewer');
      if (viewer)
        req.jf = {
          ...fixture.ctx,
          userId: viewer,
          scope: req.get('X-Fixture-Native')
            ? () => 'b2'.repeat(32)
            : fixture.ctx.scope,
          configurationRevision:
            req.get('X-Fixture-Revision') ?? fixture.ctx.configurationRevision,
        } as typeof req.jf;
      next();
    });
    app.use(router);
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const root = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
    const viewer = {
      'Content-Type': 'application/json',
      'X-Fixture-Viewer': 'viewer-one',
      'X-AIOStreams-Purpose': 'download',
    };
    const body = {
      AllVersions: true,
      SkipSubtitles: true,
      EnableRequiredHttpHeaders: true,
      VenaryoDistinctHttpVersions: true,
    };
    const post = async (opts: Record<string, unknown>, auth = viewer) => {
      const r = await fetch(root + '/Items/' + fixture.item + '/PlaybackInfo', {
        method: 'POST',
        headers: auth,
        body: JSON.stringify(opts),
      });
      expect(r.status).toBe(200);
      return (await r.json()) as {
        MediaSources: {
          Id: string;
          ETag: string;
          Path: string;
          VenaryoDownloadKey?: string;
          VenaryoDownloadScope?: string;
        }[];
      };
    };
    const redirect = async (
      id: string,
      key: string | undefined,
      status: number,
      location?: string,
      auth: Record<string, string> = viewer,
      scope?: string,
      ticket?: string
    ) => {
      const query = new URLSearchParams({ MediaSourceId: id });
      if (key !== undefined) query.set('VenaryoDownloadKey', key);
      if (ticket !== undefined) query.set('VenaryoDownloadScope', ticket);
      const r = await fetch(
        root + '/Items/' + fixture.item + '/Download?' + query,
        {
          headers: { ...auth, 'X-Venaryo-Download-Header-Scope': '1' },
          redirect: 'manual',
        }
      );
      expect(r.status).toBe(status);
      expect(r.headers.get('location')).toBe(location ?? null);
      expect(r.headers.get('x-venaryo-download-header-scope')).toBe(
        scope ?? null
      );
      await r.body?.cancel();
    };
    const originalExtension = fixture.records[0].extension;
    try {
      const [protectedSource, plain] = fixture.records;
      // Stored probing can enrich the chosen source after dedup. Reflect
      // that final descriptor in its issued key instead of a stale key.
      fixture.probe.mockImplementationOnce(async () => {
        protectedSource.extension = {
          ...originalExtension,
          ...{ languages: ['Portuguese (Brazil)'] },
        };
      });
      const listing = await post(body);
      expect(listing.MediaSources.map((s) => s.Id)).toEqual([
        fixture.protectedId,
        fixture.plain,
        fixture.invalid,
      ]);
      expect(listing.MediaSources.map((s) => s.ETag)).toEqual([
        fixture.protectedId,
        fixture.plain,
        fixture.invalid,
      ]);
      const first = listing.MediaSources[0],
        second = listing.MediaSources[1];
      fixture.downloadLog.mockClear();
      expect(first.VenaryoDownloadKey).toMatch(/^[a-f0-9]{64}$/);
      expect(second.VenaryoDownloadKey).toMatch(/^[a-f0-9]{64}$/);
      await redirect(
        first.Id,
        first.VenaryoDownloadKey,
        302,
        protectedSource.url,
        viewer,
        downloadHeaderScope(protectedSource as unknown as MediaSourceRecord)
      );
      await redirect(second.Id, second.VenaryoDownloadKey, 302, plain.url);
      await redirect(first.Id, first.VenaryoDownloadKey, 401, undefined, {});
      await redirect(first.Id, first.VenaryoDownloadKey, 404, undefined, {
        ...viewer,
        'X-Fixture-Viewer': 'viewer-two',
      });
      await redirect(second.Id, first.VenaryoDownloadKey, 404);
      await redirect(fixture.item, first.VenaryoDownloadKey, 404);
      const observed = fixture.downloadLog.mock.calls.filter(
        (call) => call[1] === 'native download handoff'
      );
      expect(observed.map(([event]) => event)).toEqual([
        { operation: 'resolve', status: 302, authenticated: true, exact: true },
        { operation: 'resolve', status: 302, authenticated: true, exact: true },
        {
          operation: 'resolve',
          status: 401,
          authenticated: false,
          exact: true,
        },
        { operation: 'resolve', status: 404, authenticated: true, exact: true },
        { operation: 'resolve', status: 404, authenticated: true, exact: true },
        { operation: 'resolve', status: 404, authenticated: true, exact: true },
      ]);
      expect(JSON.stringify(observed)).not.toContain('fixture-private');
      expect(JSON.stringify(observed)).not.toContain(first.VenaryoDownloadKey);
      // A native User-Agent can activate a different configuration variant;
      // resolve only the original signed memo, not an arbitrary other scope.
      const native = { ...viewer, 'X-Fixture-Native': '1' };
      expect(first.VenaryoDownloadScope).toMatch(/^v1\./);
      await redirect(
        first.Id,
        first.VenaryoDownloadKey,
        404,
        undefined,
        native
      );
      await redirect(
        first.Id,
        first.VenaryoDownloadKey,
        302,
        protectedSource.url,
        native,
        downloadHeaderScope(protectedSource as unknown as MediaSourceRecord),
        first.VenaryoDownloadScope
      );
      await redirect(
        first.Id,
        first.VenaryoDownloadKey,
        404,
        undefined,
        { ...native, 'X-Fixture-Revision': 'changed-parent-revision' },
        undefined,
        first.VenaryoDownloadScope
      );
      await redirect(
        first.Id,
        first.VenaryoDownloadKey,
        404,
        undefined,
        { ...native, 'X-Fixture-Viewer': 'viewer-two' },
        undefined,
        first.VenaryoDownloadScope
      );
      await redirect(
        second.Id,
        second.VenaryoDownloadKey,
        404,
        undefined,
        native,
        undefined,
        first.VenaryoDownloadScope
      );
      await redirect(
        first.Id,
        first.VenaryoDownloadKey,
        404,
        undefined,
        native,
        undefined,
        first.VenaryoDownloadScope + '0'
      );
      const select = new URLSearchParams({
        MediaSourceId: first.Id,
        VenaryoDownloadKey: first.VenaryoDownloadKey!,
        VenaryoDownloadScope: first.VenaryoDownloadScope!,
      });
      const chosen = await fetch(
        root + '/Items/' + fixture.item + '/ChooseFile?' + select,
        {
          method: 'POST',
          headers: native,
          body: JSON.stringify({
            Files: [{ Name: 'fixture.mp4', Size: 1024 }],
          }),
        }
      );
      expect(chosen.status).toBe(200);
      await chosen.body?.cancel();
      const legacy = await post({
        ...body,
        VenaryoDistinctHttpVersions: false,
      });
      expect(legacy.MediaSources[0]).toMatchObject({
        Id: fixture.item,
        ETag: fixture.protectedId,
      });
      expect(legacy.MediaSources[0].VenaryoDownloadKey).toBeUndefined();
      await redirect(fixture.item, undefined, 302, plain.url);
      const named = await post({ ...body, MediaSourceId: fixture.protectedId });
      expect(named.MediaSources.map((s) => s.Id)).toEqual([
        fixture.protectedId,
      ]);
      expect(named.MediaSources[0].VenaryoDownloadKey).toBeUndefined();
      const anonymous = await post(body, { ...viewer, 'X-Fixture-Viewer': '' });
      expect(anonymous.MediaSources[0].Id).toBe(fixture.item);
      expect(anonymous.MediaSources[0].VenaryoDownloadKey).toBeUndefined();
    } finally {
      fixture.records[0].extension = originalExtension;
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('keeps the healthy thirteenth version in the real retained cache and promotes only its exact authenticated choice', async () => {
    const original = [...fixture.records];
    const base = original[0];
    const duplicate = (i: number) => ({
      ...base,
      msid: (100 + i).toString(16).padStart(32, '0'),
      extension: { ...base.extension, index: i },
    });
    const repeated = Array.from({ length: 12 }, (_, i) => duplicate(i));
    const mirror = {
      ...duplicate(12),
      msid: 'ef'.repeat(16),
      url: 'https://mirror.example.test/working.mp4',
    };
    // Only the first two records fit in this memo's normal version cap.
    fixture.records.splice(0, fixture.records.length, ...repeated.slice(0, 2));
    fixture.memo.more = 11;
    await writeMoreSources(fixture.memo.psid, [
      ...repeated.slice(2),
      mirror,
    ] as unknown as MediaSourceRecord[]);
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      const viewer = req.get('X-Fixture-Viewer');
      if (viewer) req.jf = { ...fixture.ctx, userId: viewer } as typeof req.jf;
      next();
    });
    app.use(router);
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const root = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
    const viewer = {
      'Content-Type': 'application/json',
      'X-Fixture-Viewer': 'viewer-one',
      'X-AIOStreams-Purpose': 'download',
      'X-Venaryo-Download-Header-Scope': '1',
    };
    const body = {
      AllVersions: true,
      SkipSubtitles: true,
      EnableRequiredHttpHeaders: true,
      VenaryoDistinctHttpVersions: true,
    };
    const path = '/Items/' + fixture.item;
    try {
      const response = await fetch(root + path + '/PlaybackInfo', {
        method: 'POST',
        headers: viewer,
        body: JSON.stringify(body),
      });
      expect(response.status).toBe(200);
      const list = (await response.json()) as {
        MediaSources: {
          Id: string;
          Path: string;
          VenaryoDownloadKey: string;
        }[];
      };
      expect(list.MediaSources.map((s) => s.Id)).toEqual([
        repeated[0].msid,
        mirror.msid,
      ]);
      expect(
        new Set(list.MediaSources.map((s) => s.VenaryoDownloadKey)).size
      ).toBe(2);
      expect(fixture.records).toHaveLength(2);
      const selected = list.MediaSources[1];
      const legacyPath = root + path + '/Download?MediaSourceId=' + selected.Id;
      const exactPath =
        legacyPath + '&VenaryoDownloadKey=' + selected.VenaryoDownloadKey;
      const read = async (
        url: string,
        auth: Record<string, string>,
        status: number,
        destination?: string,
        scope?: string
      ) => {
        const r = await fetch(url, { headers: auth, redirect: 'manual' });
        expect(r.status).toBe(status);
        expect(r.headers.get('location')).toBe(destination ?? null);
        expect(r.headers.get('x-venaryo-download-header-scope')).toBe(
          scope ?? null
        );
        await r.body?.cancel();
      };
      fixture.writeMemo.mockClear();
      await read(legacyPath, viewer, 404);
      await read(exactPath, {}, 401);
      await read(
        exactPath,
        { ...viewer, 'X-Fixture-Viewer': 'viewer-two' },
        404
      );
      await read(
        legacyPath +
          '&VenaryoDownloadKey=' +
          list.MediaSources[0].VenaryoDownloadKey,
        viewer,
        404
      );
      expect(fixture.records).toHaveLength(2);
      expect(fixture.writeMemo).not.toHaveBeenCalled();
      await read(
        exactPath,
        viewer,
        302,
        mirror.url,
        downloadHeaderScope(mirror as unknown as MediaSourceRecord)
      );
      expect(fixture.records.map((s) => s.msid)).toEqual([
        repeated[0].msid,
        repeated[1].msid,
        mirror.msid,
      ]);
      expect(fixture.writeMemo).toHaveBeenCalledOnce();
      expect(fixture.writeMemo).toHaveBeenCalledWith(
        fixture.memo,
        fixture.ctx.scope(),
        fixture.ctx.profile.id
      );
      const promoted = await resolveByItem(
        fixture.ctx.uuid,
        fixture.ctx.scope(),
        fixture.item
      );
      expect(promoted?.sources.map((s) => s.msid)).toEqual([
        repeated[0].msid,
        repeated[1].msid,
        mirror.msid,
      ]);
      await read(
        legacyPath,
        viewer,
        302,
        mirror.url,
        downloadHeaderScope(mirror as unknown as MediaSourceRecord)
      );
      // Reused slot IDs can no longer silently switch to another delivery.
      fixture.records[2] = {
        ...mirror,
        url: 'https://mirror.example.test/replaced.mp4',
      };
      await read(exactPath, viewer, 404);
      const rejected = await fetch(
        root +
          path +
          '/ChooseFile?MediaSourceId=' +
          mirror.msid +
          '&VenaryoDownloadKey=' +
          selected.VenaryoDownloadKey,
        {
          method: 'POST',
          headers: viewer,
          body: JSON.stringify({
            Files: [{ Name: 'fixture.mp4', Size: 1024 }],
          }),
        }
      );
      expect(rejected.status).toBe(404);
      await rejected.body?.cancel();
    } finally {
      fixture.records.splice(0, fixture.records.length, ...original);
      fixture.memo.more = undefined;
      fixture.writeMemo.mockClear();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('collapses the exact 12 duplicate slots before the healthy thirteenth and marks only authenticated source redirects', async () => {
    const original = [...fixture.records];
    const base = original[1];
    const repeated = Array.from({ length: 12 }, (_, i) => ({
      ...base,
      msid: i === 0 ? fixture.plain : String(i + 10).padStart(32, '0'),
      extension: { ...base.extension },
    }));
    const mirror = {
      ...base,
      msid: 'ef'.repeat(16),
      url: 'https://mirror.example.test/working.mp4',
    };
    fixture.records.splice(0, fixture.records.length, ...repeated, mirror);
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      const viewer = req.get('X-Fixture-Viewer');
      if (viewer) req.jf = { ...fixture.ctx, userId: viewer } as typeof req.jf;
      next();
    });
    app.use(router);
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const root = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
    const viewer = {
      'Content-Type': 'application/json',
      'X-Fixture-Viewer': 'viewer-one',
      'X-AIOStreams-Purpose': 'download',
    };
    const body = {
      AllVersions: true,
      VenaryoDistinctHttpVersions: true,
      SkipSubtitles: true,
    };
    const post = async (
      headers: Record<string, string>,
      opts: Record<string, unknown> = body
    ) => {
      const r = await fetch(root + '/Items/' + fixture.item + '/PlaybackInfo', {
        method: 'POST',
        headers,
        body: JSON.stringify(opts),
      });
      expect(r.status).toBe(200);
      return (await r.json()) as {
        MediaSources: {
          Id: string;
          Path: string;
          VenaryoDownloadKey?: string;
        }[];
      };
    };
    try {
      const selected = await post(viewer);
      expect(selected.MediaSources.map((s) => s.Id)).toEqual([
        fixture.plain,
        mirror.msid,
      ]);
      const keys = selected.MediaSources.map((s) => s.VenaryoDownloadKey);
      expect(keys.every((k) => /^[a-f0-9]{64}$/.test(k ?? ''))).toBe(true);
      expect(new Set(keys).size).toBe(2);
      const different = await post({
        ...viewer,
        'X-Fixture-Viewer': 'viewer-two',
      });
      expect(different.MediaSources[0].VenaryoDownloadKey).not.toBe(keys[0]);
      const oldClient = await post(viewer, {
        ...body,
        VenaryoDistinctHttpVersions: false,
      });
      expect(oldClient.MediaSources).toHaveLength(13);
      expect(oldClient.MediaSources.every((s) => !s.VenaryoDownloadKey)).toBe(
        true
      );
      const anon = await post({
        'Content-Type': 'application/json',
        'X-AIOStreams-Purpose': 'download',
      });
      expect(anon.MediaSources.every((s) => !s.VenaryoDownloadKey)).toBe(true);
      const named = await post(viewer, {
        ...body,
        MediaSourceId: repeated[11].msid,
      });
      expect(named.MediaSources[0].Id).toBe(repeated[11].msid);
      expect(named.MediaSources[0].VenaryoDownloadKey).toBeUndefined();
      const path =
        '/Items/' + fixture.item + '/Download?MediaSourceId=' + fixture.plain;
      const good = await fetch(root + path, {
        headers: viewer,
        redirect: 'manual',
      });
      expect(good.status).toBe(302);
      expect(good.headers.get('x-venaryo-download-source')).toBe('1');
      await good.body?.cancel();
      const without = await fetch(root + path, { redirect: 'manual' });
      expect(without.headers.get('x-venaryo-download-source')).toBeNull();
      await without.body?.cancel();
      const legacy = await fetch(
        root +
          '/Videos/' +
          fixture.item +
          '/stream?MediaSourceId=' +
          fixture.plain,
        { headers: viewer, redirect: 'manual' }
      );
      expect(legacy.headers.get('x-venaryo-download-source')).toBeNull();
      await legacy.body?.cancel();
    } finally {
      fixture.records.splice(0, fixture.records.length, ...original);
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
