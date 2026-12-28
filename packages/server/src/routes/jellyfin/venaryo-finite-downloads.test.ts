import express from 'express';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rm,
  writeFile,
} from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';

vi.mock('@aiostreams/core', async () => {
  vi.stubEnv('BASE_URL', 'https://player.example.test');
  vi.stubEnv('SECRET_KEY', '6'.repeat(64));
  vi.stubEnv('REDIS_URI', '');
  const { createRequire } = await import('node:module');
  return createRequire(import.meta.url)('../../../../core/dist/index.js');
});
vi.mock('../../viewer-access.js', () => ({ viewerDenial: () => undefined }));
vi.mock('../../discord-membership.js', () => ({
  discordRestriction: vi.fn(() => null),
}));
vi.mock('./context.js', () => ({
  param: (req: express.Request, name: string) => String(req.params[name] ?? ''),
  qs: (req: express.Request, name: string) => req.query[name],
}));

import {
  createFiniteDownloadRouter,
  finiteHlsInput,
  isFiniteDownloadOwnerCurrent,
} from './venaryo-finite-downloads.js';
import {
  DirectMediaSessionRepository,
  HlsDownloadError,
  UserRepository,
  packageFiniteHlsVod,
  type MediaSourceRecord,
} from '@aiostreams/core';

import { discordRestriction } from '../../discord-membership.js';
import { revisionKey } from './committed-config-revision.js';

const itemId = 'a'.repeat(32),
  sourceId = 'b'.repeat(32),
  key = 'c'.repeat(64);
const owner = {
  uuid: 'fixture',
  profileId: 'viewer',
  userId: 'viewer',
  revision: 'revision',
  sessionId: 'session',
  issuedAt: 1,
  tokenHash: 'token-hash',
};
const auth = { 'X-Fixture-Viewer': 'yes' };
const selection = { itemId, sourceId, key };

async function waitUntil(check: () => boolean | Promise<boolean>) {
  const end = Date.now() + 2000;
  while (!(await check())) {
    if (Date.now() > end) throw new Error('Fixture did not settle');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

it('finite HLS admission is direct, non-live and exact public origin only', () => {
  const base = {
    url: 'https://source.example.test/index.m3u8',
    live: false,
    container: 'm3u8',
    extension: { type: 'live', proxied: false },
    requiresResponseHeaders: false,
    requestHeaders: { Referer: 'https://source.example.test/' },
  } as unknown as MediaSourceRecord;
  expect(finiteHlsInput(base, owner)?.url).toBe(base.url);
  for (const candidate of [
    { ...base, live: true },
    { ...base, url: 'http://source.example.test/index.m3u8' },
    { ...base, url: 'https://127.0.0.1/index.m3u8' },
    { ...base, url: 'https://source.example.test:1234/index.m3u8' },
    { ...base, url: 'https://player.example.test/index.m3u8' },
    {
      ...base,
      url: 'https://source.example.test/manifest.mpd',
      container: 'dash',
    },
    { ...base, extension: { ...base.extension, proxied: true } },
    { ...base, requiresResponseHeaders: true },
    { ...base, requestHeaders: { Host: 'internal.example.test' } },
  ])
    expect(finiteHlsInput(candidate, owner)).toBeUndefined();
});

it('rechecks the signed login and committed child/parent witness without a bearer', async () => {
  const state = {
    revision: 'child-1',
    parentUuid: 'parent',
    parentRevision: 'parent-1',
  };
  const inherited = { ...owner, revision: revisionKey(state) };
  const revisions = vi
    .spyOn(UserRepository, 'getConfigRevisionWithParent')
    .mockResolvedValue(state);
  const session = vi
    .spyOn(DirectMediaSessionRepository, 'activeFor')
    .mockResolvedValue(true);
  const discord = vi.mocked(discordRestriction);
  try {
    expect(await isFiniteDownloadOwnerCurrent(inherited)).toBe(true);
    expect(session).toHaveBeenCalledWith(owner.sessionId, owner.uuid);
    expect(discord).toHaveBeenCalledWith(owner.uuid, owner.issuedAt);
    for (const next of [
      { ...state, revision: 'child-2' },
      { ...state, parentRevision: 'parent-2' },
      { ...state, parentRevision: null },
      null,
    ]) {
      revisions.mockResolvedValue(next);
      expect(await isFiniteDownloadOwnerCurrent(inherited)).toBe(false);
    }
    revisions.mockResolvedValue(state);
    session.mockResolvedValue(false);
    expect(await isFiniteDownloadOwnerCurrent(inherited)).toBe(false);
    session.mockResolvedValue(true);
    discord.mockReturnValue('reauth');
    expect(await isFiniteDownloadOwnerCurrent(inherited)).toBe(false);
    discord.mockReturnValue('role');
    expect(await isFiniteDownloadOwnerCurrent(inherited)).toBe(false);
    discord.mockReturnValue(null);
    revisions.mockRejectedValue(new Error('database unavailable'));
    expect(await isFiniteDownloadOwnerCurrent(inherited)).toBe(false);
  } finally {
    revisions.mockRestore();
    session.mockRestore();
    discord.mockReturnValue(null);
  }
});

it('prepares asynchronously, reattaches only exact owner+selection and serves immutable range bytes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'finite-download-route-test-'));
  const path = join(dir, 'fixture.mkv');
  const bytes = Buffer.from(Array.from({ length: 1024 }, (_, i) => i & 255));
  await writeFile(path, bytes);
  let release!: () => void;
  const gated = new Promise<void>((resolve) => {
    release = resolve;
  });
  const revision = vi
    .spyOn(UserRepository, 'getConfigRevisionWithParent')
    .mockResolvedValue({
      revision: owner.revision,
      parentUuid: null,
      parentRevision: null,
    });
  const session = vi
    .spyOn(DirectMediaSessionRepository, 'activeFor')
    .mockResolvedValue(true);
  let disposed = 0;
  const pack = vi.fn(async () => {
    await gated;
    return {
      path,
      size: bytes.length,
      durationSeconds: 1,
      dispose: async () => {
        disposed++;
      },
    };
  });
  const resolve = vi.fn(async () => ({
    ...selection,
    owner,
    url: 'https://source.example.test/index.m3u8',
    origin: 'https://source.example.test',
  }));
  const runtime = createFiniteDownloadRouter({
    enabled: () => true,
    owner(req) {
      return req.get('X-Fixture-Viewer') === 'yes'
        ? owner
        : req.get('X-Fixture-Viewer') === 'other'
          ? { ...owner, sessionId: 'other', tokenHash: 'other' }
          : undefined;
    },
    active: isFiniteDownloadOwnerCurrent,
    validateSelection: (req) =>
      req.query.VenaryoDownloadScope === 'fixture-ticket',
    resolve,
    package: pack,
    sweepMs: 10,
  });
  const app = express().use(runtime.router);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const root =
    'http://127.0.0.1:' + (server.address() as { port: number }).port;
  const prep =
    root +
    '/Items/' +
    itemId +
    '/VenaryoDownload/Prepare?MediaSourceId=' +
    sourceId +
    '&VenaryoDownloadKey=' +
    key +
    '&VenaryoDownloadScope=fixture-ticket';
  try {
    const request = (
      url: string,
      method: string,
      headers: Record<string, string> = auth
    ) => fetch(url, { method, headers });
    const noAuth = await request(prep, 'POST', {});
    expect(noAuth.status).toBe(401);
    await noAuth.body?.cancel();
    const preparing = await request(prep, 'POST');
    expect(preparing.status).toBe(202);
    const pending = (await preparing.json()) as {
      Id: string;
      State: string;
      Format: string;
    };
    expect(pending).toMatchObject({ State: 'preparing', Format: 'mkv' });
    expect(pending.Id).toMatch(/^[a-f0-9]{48}$/);
    const job = root + '/Venaryo/Downloads/' + pending.Id;
    const again = await request(prep, 'POST');
    expect(((await again.json()) as { Id: string }).Id).toBe(pending.Id);
    expect(resolve).toHaveBeenCalledOnce();
    expect(pack).toHaveBeenCalledOnce();
    const missingTicket = await request(
      prep.replace('&VenaryoDownloadScope=fixture-ticket', ''),
      'POST'
    );
    expect(missingTicket.status).toBe(404);
    await missingTicket.body?.cancel();
    for (const [url, method, headers, expected] of [
      [job, 'GET', { 'X-Fixture-Viewer': 'other' }, 404],
      [job, 'DELETE', { 'X-Fixture-Viewer': 'other' }, 404],
      [job + '/File', 'GET', auth, 409],
      [prep, 'POST', { 'X-Fixture-Viewer': 'other' }, 429],
    ] as const) {
      const response = await request(url, method, headers);
      expect(response.status).toBe(expected);
      await response.body?.cancel();
    }
    release();
    await waitUntil(async () => {
      const poll = await request(job, 'GET');
      return (
        poll.ok && ((await poll.json()) as { State: string }).State === 'ready'
      );
    });
    const etag = '"' + createHash('sha256').update(bytes).digest('hex') + '"';
    const partial = await request(job + '/File', 'GET', {
      ...auth,
      Range: 'bytes=10-19',
      'If-Range': etag,
    });
    expect(partial.status).toBe(206);
    expect(partial.headers.get('Content-Range')).toBe('bytes 10-19/1024');
    expect(partial.headers.get('ETag')).toBe(etag);
    expect(Buffer.from(await partial.arrayBuffer())).toEqual(
      bytes.subarray(10, 20)
    );
    const full = await request(job + '/File', 'GET', {
      ...auth,
      Range: 'bytes=10-',
      'If-Range': '"stale"',
    });
    expect(full.status).toBe(200);
    expect(Buffer.from(await full.arrayBuffer())).toEqual(bytes);
    const invalid = await request(job + '/File', 'GET', {
      ...auth,
      Range: 'bytes=2000-',
    });
    expect(invalid.status).toBe(416);
    expect(invalid.headers.get('Content-Range')).toBe('bytes */1024');
    const head = await request(job + '/File', 'HEAD');
    expect(head.headers.get('Content-Length')).toBe('1024');
    expect(head.headers.get('Cache-Control')).toBe('private, no-store');
    revision.mockResolvedValue({
      revision: 'new-config',
      parentUuid: null,
      parentRevision: null,
    });
    const revoked = await request(job + '/File', 'GET');
    expect([401, 404]).toContain(revoked.status);
    await revoked.body?.cancel();
    await waitUntil(() => disposed === 1);
  } finally {
    release();
    await runtime.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(dir, { recursive: true, force: true });
    revision.mockRestore();
    session.mockRestore();
  }
});

it.each(['cancelled', 'cleanup', 'revision'] as const)(
  'retirement %s aborts preparation, never publishes partial files and retains failed cleanup',
  async (cause) => {
    let aborted = false;
    const revision = vi
      .spyOn(UserRepository, 'getConfigRevisionWithParent')
      .mockResolvedValue({
        revision: owner.revision,
        parentUuid: null,
        parentRevision: null,
      });
    const session = vi
      .spyOn(DirectMediaSessionRepository, 'activeFor')
      .mockResolvedValue(true);
    const runtime = createFiniteDownloadRouter({
      enabled: () => true,
      owner: (req) =>
        req.get('X-Fixture-Viewer') === 'yes' ? owner : undefined,
      active: isFiniteDownloadOwnerCurrent,
      validateSelection: (req) =>
        req.query.VenaryoDownloadScope === 'fixture-ticket',
      resolve: async () => ({
        ...selection,
        owner,
        url: 'https://source.example.test/index.m3u8',
        origin: 'https://source.example.test',
      }),
      package: async (_input, signal) =>
        new Promise((_resolve, reject) =>
          signal.addEventListener(
            'abort',
            () => {
              aborted = true;
              reject(
                new HlsDownloadError(
                  cause === 'cleanup' ? 'cleanup' : 'cancelled'
                )
              );
            },
            { once: true }
          )
        ),
      sweepMs: 10,
    });
    const server = express().use(runtime.router).listen(0, '127.0.0.1');
    await once(server, 'listening');
    const root =
      'http://127.0.0.1:' + (server.address() as { port: number }).port;
    try {
      const response = await fetch(
        root +
          '/Items/' +
          itemId +
          '/VenaryoDownload/Prepare?MediaSourceId=' +
          sourceId +
          '&VenaryoDownloadKey=' +
          key +
          '&VenaryoDownloadScope=fixture-ticket',
        { method: 'POST', headers: auth }
      );
      const { Id } = (await response.json()) as { Id: string };
      const job = root + '/Venaryo/Downloads/' + Id;
      if (cause === 'revision') {
        revision.mockResolvedValue({
          revision: 'new-config',
          parentUuid: null,
          parentRevision: null,
        });
      } else {
        const removed = await fetch(job, { method: 'DELETE', headers: auth });
        expect(removed.status).toBe(204);
      }
      await waitUntil(() => aborted);
      const file = await fetch(job + '/File', { headers: auth });
      expect([401, 404]).toContain(file.status);
      await file.body?.cancel();
      await runtime.close();
      if (cause === 'cleanup') {
        const second = await fetch(response.url, {
          method: 'POST',
          headers: { ...auth },
        });
        expect(second.status).toBe(429);
        await second.body?.cancel();
      }
    } finally {
      await runtime.close();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      revision.mockRestore();
      session.mockRestore();
    }
  }
);

it('packages a real finite clear HLS VOD and transfers a complete independently decodable offline MKV', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'finite-download-route-real-'));
  const fixture = join(dir, 'fixture'),
    staging = join(dir, 'staging');
  await mkdir(fixture);
  await mkdir(staging, { mode: 0o700 });
  const execute = promisify(execFile);
  const ffmpeg = '/usr/bin/ffmpeg',
    ffprobe = '/usr/bin/ffprobe';
  await execute(
    ffmpeg,
    [
      '-nostdin',
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=160x90:rate=12',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=44100',
      '-t',
      '2',
      '-c:v',
      'libx264',
      '-threads',
      '1',
      '-preset',
      'ultrafast',
      '-pix_fmt',
      'yuv420p',
      '-g',
      '12',
      '-keyint_min',
      '12',
      '-sc_threshold',
      '0',
      '-c:a',
      'aac',
      '-f',
      'hls',
      '-hls_time',
      '1',
      '-hls_playlist_type',
      'vod',
      '-hls_segment_filename',
      join(fixture, 'part%d.ts'),
      join(fixture, 'index.m3u8'),
    ],
    { timeout: 15_000 }
  );
  const origin = 'https://fixture.invalid';
  const runtime = createFiniteDownloadRouter({
    enabled: () => true,
    owner: (req) => (req.get('X-Fixture-Viewer') === 'yes' ? owner : undefined),
    active: async () => true,
    validateSelection: (req) =>
      req.query.VenaryoDownloadScope === 'fixture-ticket',
    resolve: async () => ({
      ...selection,
      owner,
      url: origin + '/index.m3u8',
      origin,
    }),
    package: async (input, signal, progress) =>
      packageFiniteHlsVod({
        playlistUrl: input.url,
        authorizedOrigins: [origin],
        tempRoot: staging,
        ffmpegPath: ffmpeg,
        ffprobePath: ffprobe,
        limits: {
          maxSegments: 64,
          maxPlaylistBytes: 64 * 1024,
          maxSegmentBytes: 2 * 1024 ** 2,
          maxTotalBytes: 16 * 1024 ** 2,
          maxOutputBytes: 16 * 1024 ** 2,
          maxDurationSeconds: 100,
          maxWallTimeMs: 20_000,
          maxRequestMs: 2_000,
          minFreeBytes: 0,
        },
        signal,
        onProgress: progress,
        async fetch(url, request) {
          expect(url.origin).toBe(origin);
          expect(request.signal.aborted).toBe(false);
          expect(url.pathname).toMatch(/^\/(?:index\.m3u8|part[0-9]+\.ts)$/);
          const bytes = await readFile(join(fixture, url.pathname.slice(1)));
          expect(bytes.length).toBeLessThanOrEqual(request.maxBytes);
          return {
            body: bytes,
            finalUrl: url.href,
            contentType:
              request.kind === 'playlist'
                ? 'application/vnd.apple.mpegurl'
                : 'video/mp2t',
          };
        },
      }),
    sweepMs: 10,
  });
  const server = express().use(runtime.router).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const root =
    'http://127.0.0.1:' + (server.address() as { port: number }).port;
  try {
    const prep = await fetch(
      root +
        '/Items/' +
        itemId +
        '/VenaryoDownload/Prepare?MediaSourceId=' +
        sourceId +
        '&VenaryoDownloadKey=' +
        key +
        '&VenaryoDownloadScope=fixture-ticket',
      { method: 'POST', headers: auth }
    );
    expect(prep.status).toBe(202);
    const { Id } = (await prep.json()) as { Id: string };
    const job = root + '/Venaryo/Downloads/' + Id;
    // Preparation is asynchronous; no manifest bytes are published as a video.
    const until = Date.now() + 20_000;
    for (;;) {
      const poll = await fetch(job, { headers: auth });
      const state = (await poll.json()) as { State: string; Error?: string };
      if (state.State === 'ready') break;
      expect(state.State, state.Error).toBe('preparing');
      if (Date.now() >= until)
        throw new Error('Real packaging failed to settle');
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const file = await fetch(job + '/File', { headers: auth });
    expect(file.status).toBe(200);
    expect(file.headers.get('Content-Type')).toBe('video/x-matroska');
    const body = Buffer.from(await file.arrayBuffer());
    expect(body.subarray(0, 4).toString('hex')).toBe('1a45dfa3');
    const offline = join(dir, 'downloaded.mkv');
    await writeFile(offline, body);
    const result = await execute(
      ffprobe,
      ['-v', 'error', '-show_streams', '-of', 'json', offline],
      { timeout: 10_000 }
    );
    const streams = (
      JSON.parse(result.stdout) as {
        streams: { codec_type: string; codec_name: string }[];
      }
    ).streams;
    expect(streams).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ codec_type: 'video', codec_name: 'h264' }),
        expect.objectContaining({ codec_type: 'audio', codec_name: 'aac' }),
      ])
    );
    // Decode the actual downloaded file from disk with no network source.
    await execute(
      ffmpeg,
      [
        '-nostdin',
        '-v',
        'error',
        '-protocol_whitelist',
        'file,pipe',
        '-i',
        offline,
        '-f',
        'null',
        '-',
      ],
      { timeout: 10_000 }
    );
    const range = await fetch(job + '/File', {
      headers: { ...auth, Range: 'bytes=0-31' },
    });
    expect(range.status).toBe(206);
    expect(Buffer.from(await range.arrayBuffer())).toEqual(
      body.subarray(0, 32)
    );
    const cancel = await fetch(job, { method: 'DELETE', headers: auth });
    expect(cancel.status).toBe(204);
    await runtime.close();
    expect(await readdir(staging)).toEqual([]);
    const after = await fetch(job + '/File', { headers: auth });
    expect(after.status).toBe(404);
    await after.body?.cancel();
  } finally {
    await runtime.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);
