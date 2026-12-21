import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import '../index.js';
import { initialiseConfig } from '../config/index.js';
import { closeDb, initDb } from '../db/db.js';
import type { ParsedStream } from '../db/schemas.js';
import { applyStoredMediaInfo, sourceRecordFrom } from '../jellyfin/media.js';
import {
  onProxiedPlay,
  probeBeforePlay,
  queueTorrentProbe,
  queueUsenetProbe,
} from './play.js';
import { TorrentLibraryRepository } from '../db/repositories/torrent-library.js';
import { UsenetLibraryRepository } from '../db/repositories/usenet-library.js';
import { mediaInfoProber, type ProbeTarget } from './probe.js';

let temp: string | undefined;
before(async () => {
  temp = await mkdtemp(join(tmpdir(), 'venaryo-probe-identity-'));
  await initDb(`sqlite://${join(temp, 'fixture.sqlite')}`);
  await initialiseConfig();
});
after(async () => {
  try {
    await closeDb();
  } finally {
    if (temp) await rm(temp, { recursive: true, force: true });
  }
});

// Two real PCM streams long enough for the production reader's plausibility check.
// They have the same size, no media filename, and different byte rates and lengths.
function wave(sampleRate: number): Buffer {
  const dataSize = 16 * 1024 * 1024;
  const body = Buffer.alloc(44 + dataSize);
  body.write('RIFF');
  body.writeUInt32LE(36 + dataSize, 4);
  body.write('WAVEfmt ', 8);
  body.writeUInt32LE(16, 16);
  body.writeUInt16LE(1, 20);
  body.writeUInt16LE(1, 22);
  body.writeUInt32LE(sampleRate, 24);
  body.writeUInt32LE(sampleRate * 2, 28);
  body.writeUInt16LE(2, 32);
  body.writeUInt16LE(16, 34);
  body.write('data', 36);
  body.writeUInt32LE(dataSize, 40);
  return body;
}

test(
  'concurrent unknown pack members verify only the runtime measured for their own URL',
  {
    skip: !existsSync('/usr/bin/ffprobe'),
    timeout: 30_000,
  },
  async (t) => {
    const a = wave(32768);
    const b = wave(65536);
    const opens: string[] = [];
    const origin = createServer((req, res) => {
      const path = req.url ?? '';
      const body =
        path === '/episode-a' ? a : path === '/episode-b' ? b : undefined;
      const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
      if (!body || !range) {
        res.writeHead(404).end();
        return;
      }
      const start = Number(range[1]);
      const end = range[2]
        ? Math.min(Number(range[2]), body.length - 1)
        : body.length - 1;
      if (start === 0 && end === 0) opens.push(path);
      res
        .writeHead(206, {
          'Content-Range': `bytes ${start}-${end}/${body.length}`,
          'Content-Length': end - start + 1,
        })
        .end(body.subarray(start, end + 1));
    });
    await new Promise<void>((resolve) =>
      origin.listen(0, '127.0.0.1', resolve)
    );
    t.after(async () => {
      origin.closeAllConnections();
      await new Promise<void>((resolve) => origin.close(() => resolve()));
    });
    const port = (origin.address() as AddressInfo).port;
    const member = (path: string) => {
      const rec = sourceRecordFrom(
        'test-viewer',
        path,
        {
          url: `http://127.0.0.1:${port}/${path}`,
          type: 'http',
          proxied: true,
        } as ParsedStream,
        { name: 'Test', description: '' },
        'Test',
        [],
        false
      );
      // A release is known, but the listing does not identify a member or filename.
      rec.mediaInfo = { releaseKeys: ['nu1:' + 'a'.repeat(32)] };
      return rec;
    };
    const records = [
      member('episode-a'),
      member('episode-b'),
      member('episode-a'),
    ];
    assert.deepEqual(
      await Promise.all(
        records.map((record) =>
          applyStoredMediaInfo(record, undefined, { waitMs: 15_000 })
        )
      ),
      [true, true, true]
    );
    assert.deepEqual(
      records.map((r) => r.verifiedDurationMs),
      [256_000, 128_000, 256_000]
    );
    assert.deepEqual(opens.sort(), ['/episode-a', '/episode-b']);
  }
);

test('native pack probes use actual file selectors rather than a shared display name', async (t) => {
  t.mock.method(
    mediaInfoProber,
    'queue',
    (target: ProbeTarget) => target.dedupeKey
  );
  t.mock.method(TorrentLibraryRepository, 'get', async () => undefined);
  t.mock.method(UsenetLibraryRepository, 'get', async () => undefined);
  const hash = 'a'.repeat(40);
  const torrent = (fileIndex: number) =>
    queueTorrentProbe({ hash, fileIndex, filename: 'episode.mp4' }, 'jellyfin');
  const usenet = (fileIndex?: number, innerPath?: string) =>
    queueUsenetProbe(
      { hash, filename: 'episode.mp4', nzb: 'fixture', fileIndex, innerPath },
      'jellyfin'
    );
  const [torrentZero, torrentOne, torrentReplay] = await Promise.all([
    torrent(0),
    torrent(1),
    torrent(0),
  ]);
  assert.ok(torrentZero && torrentOne);
  assert.notEqual(torrentZero, torrentOne);
  assert.equal(torrentZero, torrentReplay);
  const usenetKeys = await Promise.all([
    usenet(0),
    usenet(1),
    usenet(undefined, '1'),
    usenet(),
  ]);
  assert.ok(usenetKeys.every(Boolean));
  assert.equal(new Set(usenetKeys).size, 4);
});

test('a pending header-bound HTTP read cannot certify the headerless playback URL', async (t) => {
  const keys: string[] = [];
  t.mock.method(mediaInfoProber, 'queue', (target: ProbeTarget) => {
    assert.ok(target.dedupeKey);
    keys.push(target.dedupeKey);
    return undefined; // No reader is opened.
  });
  const url = 'https://fixture.example.test/stream?view=one';
  const releaseKey = 'btih:' + 'b'.repeat(40);
  onProxiedPlay({
    path: 'jellyfin',
    from: url,
    url,
    headers: { 'X-Test-Edition': 'alternate' },
    mediaInfo: { keys: [releaseKey] },
  });
  await probeBeforePlay(
    { url, proxied: true, mediaInfo: { releaseKeys: [releaseKey] } },
    { timeoutMs: 5_000 }
  );
  assert.equal(keys.length, 2);
  assert.notEqual(keys[0], keys[1]);
  assert.ok(keys.every((k) => !k.includes(url) && !k.includes('alternate')));
});
