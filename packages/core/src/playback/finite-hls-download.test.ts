import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, basename, dirname } from 'node:path';
import { it } from 'node:test';
import {
  packageFiniteHlsVod,
  HlsDownloadError,
  type FiniteHlsDownloadOptions,
  type HlsDownloadProgress,
  type VerifiedHlsFetcher,
} from './finite-hls-download.js';

const origin = 'https://fixture.invalid',
  entry = origin + '/index.m3u8';
const ffmpeg = '/usr/bin/ffmpeg',
  ffprobe = '/usr/bin/ffprobe';
const limits = {
  maxSegments: 64,
  maxPlaylistBytes: 64 * 1024,
  maxSegmentBytes: 2 * 1024 ** 2,
  maxTotalBytes: 16 * 1024 ** 2,
  maxOutputBytes: 16 * 1024 ** 2,
  maxDurationSeconds: 100,
  maxWallTimeMs: 20_000,
  maxRequestMs: 2_000,
  minFreeBytes: 0,
};
const media = (...segments: string[]) =>
  '#EXTM3U\n#EXT-X-TARGETDURATION:1\n' +
  segments.map((name) => '#EXTINF:1,\n' + name + '\n').join('') +
  '#EXT-X-ENDLIST\n';
const playlist = (url: URL, text: string) => ({
  finalUrl: url.href,
  body: Buffer.from(text),
  contentType: 'application/vnd.apple.mpegurl',
});
async function setup() {
  const root = await mkdtemp(join(tmpdir(), 'finite-vod-test-'));
  await mkdir(join(root, 'temporary'), { mode: 0o700 });
  return { root, temporary: join(root, 'temporary') };
}
function options(
  temporary: string,
  fetch: VerifiedHlsFetcher,
  extra: Partial<FiniteHlsDownloadOptions> = {}
): FiniteHlsDownloadOptions {
  return {
    playlistUrl: entry,
    authorizedOrigins: [origin],
    tempRoot: temporary,
    fetch,
    ffmpegPath: ffmpeg,
    ffprobePath: ffprobe,
    limits,
    ...extra,
  };
}
const errorCode = (code: string) => (error: unknown) =>
  error instanceof HlsDownloadError && error.code === code;
async function generated(
  root: string,
  format: 'mpegts' | 'fmp4',
  audio: boolean
) {
  const dir = join(root, 'fixture');
  await mkdir(dir);
  const args = [
    '-nostdin',
    '-hide_banner',
    '-loglevel',
    'error',
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=160x90:rate=12',
  ];
  if (audio)
    args.push('-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100');
  args.push(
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
    '0'
  );
  if (audio) args.push('-c:a', 'aac');
  args.push(
    '-f',
    'hls',
    '-hls_time',
    '1',
    '-hls_playlist_type',
    'vod',
    '-hls_segment_type',
    format
  );
  if (format === 'fmp4') args.push('-hls_fmp4_init_filename', 'init.mp4');
  args.push(
    '-hls_segment_filename',
    join(dir, 'part%d.' + (format === 'mpegts' ? 'ts' : 'm4s')),
    join(dir, 'index.m3u8')
  );
  execFileSync(ffmpeg, args, { stdio: 'ignore', timeout: 15_000 });
  return dir;
}
for (const [format, audio, master] of [
  ['mpegts', true, true],
  ['mpegts', false, false],
  ['fmp4', true, true],
  ['fmp4', false, false],
] as const) {
  it(`packages clear finite ${format} ${audio ? 'muxed' : 'video-only'} via local files`, async () => {
    const { root, temporary } = await setup();
    try {
      const dir = await generated(root, format, audio);
      const progress: HlsDownloadProgress[] = [];
      const requested: string[] = [];
      const fetch: VerifiedHlsFetcher = async (url, opt) => {
        assert.equal(url.origin, origin);
        assert(!opt.signal.aborted);
        requested.push(url.pathname);
        if (master && url.pathname === '/index.m3u8')
          return playlist(
            url,
            '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=100000,CODECS="avc1.640014,mp4a.40.2"\n/vod/index.m3u8\n'
          );
        const name = basename(url.pathname);
        assert(
          [
            'index.m3u8',
            'init.mp4',
            'part0.ts',
            'part1.ts',
            'part0.m4s',
            'part1.m4s',
          ].includes(name),
          name
        );
        const body = await readFile(join(dir, name));
        assert(body.length <= opt.maxBytes);
        return {
          finalUrl: url.href,
          body,
          contentType:
            opt.kind === 'playlist'
              ? 'application/vnd.apple.mpegurl'
              : 'application/octet-stream',
        };
      };
      const artifact = await packageFiniteHlsVod(
        options(temporary, fetch, { onProgress: (p) => progress.push(p) })
      );
      assert(artifact.path.endsWith('/ready.mkv'));
      assert(artifact.size > 512);
      assert(artifact.durationSeconds > 1.5 && artifact.durationSeconds < 3);
      assert.equal((await stat(artifact.path)).mode & 0o777, 0o600);
      const output = JSON.parse(
        execFileSync(
          ffprobe,
          [
            '-hide_banner',
            '-loglevel',
            'error',
            '-protocol_whitelist',
            'file',
            '-show_entries',
            'stream=codec_type',
            '-of',
            'json',
            artifact.path,
          ],
          { encoding: 'utf8' }
        )
      );
      assert(
        output.streams.some(
          (s: { codec_type: string }) => s.codec_type === 'video'
        )
      );
      assert.equal(
        output.streams.some(
          (s: { codec_type: string }) => s.codec_type === 'audio'
        ),
        audio
      );
      assert.deepEqual(await readdir(dirname(artifact.path)), ['ready.mkv']);
      assert(
        progress.some(
          (p) =>
            p.phase === 'segments' &&
            p.segmentsDone === p.segmentsTotal &&
            p.bytes > 0
        )
      );
      assert(progress.some((p) => p.phase === 'remux'));
      assert(progress.some((p) => p.phase === 'verify'));
      assert(requested.length >= 3);
      await artifact.dispose();
      await artifact.dispose();
      assert.deepEqual(await readdir(temporary), []);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
}
it('rejects live, encryption, alternate renditions, byteranges, LL-HLS, discontinuity before media fetch', async () => {
  const { root, temporary } = await setup();
  try {
    const cases = [
      '#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXTINF:1,\na.ts\n',
      '#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXT-X-KEY:METHOD=AES-128,URI="key"\n#EXTINF:1,\na.ts\n#EXT-X-ENDLIST\n',
      '#EXTM3U\n#EXT-X-SESSION-KEY:METHOD=SAMPLE-AES,URI="key"\n#EXT-X-STREAM-INF:BANDWIDTH=1\nchild.m3u8\n',
      '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,AUDIO="a"\nchild.m3u8\n',
      '#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXT-X-BYTERANGE:1024@0\n#EXTINF:1,\na.ts\n#EXT-X-ENDLIST\n',
      '#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXT-X-PART:DURATION=0.1,URI="partial.ts"\n#EXTINF:1,\na.ts\n#EXT-X-ENDLIST\n',
      '#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXT-X-DISCONTINUITY\n#EXTINF:1,\na.ts\n#EXT-X-ENDLIST\n',
    ];
    for (const body of cases) {
      let calls = 0;
      const fetch: VerifiedHlsFetcher = async (url) => {
        calls++;
        return playlist(url, body);
      };
      await assert.rejects(
        packageFiniteHlsVod(options(temporary, fetch)),
        errorCode('unsupported-playlist')
      );
      assert.equal(calls, 1);
      assert.deepEqual(await readdir(temporary), []);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
it('strict origins and redirect scope reject unsafe references', async () => {
  const { root, temporary } = await setup();
  try {
    for (const name of [
      'https://other.invalid/a.ts',
      'http://fixture.invalid/a.ts',
      '//fixture.invalid@other.invalid/a.ts',
      'https://fixture.invalid/a.ts#fragment',
    ]) {
      let calls = 0;
      await assert.rejects(
        packageFiniteHlsVod(
          options(temporary, async (url) => {
            calls++;
            return playlist(url, media(name));
          })
        ),
        errorCode('unsafe-uri')
      );
      assert.equal(calls, 1);
    }
    await assert.rejects(
      packageFiniteHlsVod(
        options(temporary, async () => ({
          finalUrl: 'https://other.invalid/index.m3u8',
          body: Buffer.from(media('a.ts')),
        }))
      ),
      errorCode('unsafe-uri')
    );
    await assert.rejects(
      packageFiniteHlsVod(
        options(
          temporary,
          async () => ({
            finalUrl: 'http://fixture.invalid/index.m3u8',
            body: Buffer.from(media('a.ts')),
          }),
          { authorizedOrigins: [origin, 'http://fixture.invalid'] }
        )
      ),
      errorCode('unsafe-uri')
    );
    assert.deepEqual(await readdir(temporary), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
it('bounds segment count and oversized response; preserves authorization and rate-limit categories', async () => {
  const { root, temporary } = await setup();
  try {
    let calls = 0;
    await assert.rejects(
      packageFiniteHlsVod(
        options(
          temporary,
          async (url) => {
            calls++;
            return playlist(url, media('a.ts', 'b.ts'));
          },
          { limits: { ...limits, maxSegments: 1 } }
        )
      ),
      errorCode('limit')
    );
    assert.equal(calls, 1);
    await assert.rejects(
      packageFiniteHlsVod(
        options(temporary, async (url, opt) => ({
          finalUrl: url.href,
          body: Buffer.alloc(opt.maxBytes + 1),
        }))
      ),
      errorCode('limit')
    );
    for (const code of [
      'authorization',
      'rate-limit',
      'transport-policy',
    ] as const)
      await assert.rejects(
        packageFiniteHlsVod(
          options(temporary, async () => {
            throw new HlsDownloadError(code);
          })
        ),
        errorCode(code)
      );
    assert.deepEqual(await readdir(temporary), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
it('rejects nested master, fake HTML and truncated TS; cleans private temporary files', async () => {
  const { root, temporary } = await setup();
  try {
    let calls = 0;
    await assert.rejects(
      packageFiniteHlsVod(
        options(temporary, async (url) => {
          calls++;
          return playlist(
            url,
            '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nchild.m3u8\n'
          );
        })
      ),
      errorCode('unsupported-playlist')
    );
    assert.equal(calls, 2);
    for (const body of [
      Buffer.from('<html>error</html>'),
      Buffer.alloc(188 * 3 - 1, 0x47),
    ]) {
      await assert.rejects(
        packageFiniteHlsVod(
          options(temporary, async (url) =>
            url.pathname.endsWith('.m3u8')
              ? playlist(url, media('a.ts'))
              : {
                  finalUrl: url.href,
                  body,
                  contentType: 'application/octet-stream',
                }
          )
        ),
        errorCode('invalid-media')
      );
      assert.deepEqual(await readdir(temporary), []);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
it('cancellation and per-request timeout remove local parts', async () => {
  const { root, temporary } = await setup();
  try {
    const controller = new AbortController();
    const fetch: VerifiedHlsFetcher = async (url, opt) => {
      if (opt.kind === 'playlist') return playlist(url, media('a.ts'));
      setTimeout(() => controller.abort(), 10);
      return await new Promise(() => {});
    };
    await assert.rejects(
      packageFiniteHlsVod(
        options(temporary, fetch, { signal: controller.signal })
      ),
      errorCode('cancelled')
    );
    assert.deepEqual(await readdir(temporary), []);
    const slow: VerifiedHlsFetcher = async (url, opt) => {
      if (opt.kind === 'playlist') return playlist(url, media('a.ts'));
      return await new Promise((r) =>
        setTimeout(() => r({ finalUrl: url.href, body: Buffer.alloc(512) }), 50)
      );
    };
    await assert.rejects(
      packageFiniteHlsVod(
        options(temporary, slow, { limits: { ...limits, maxRequestMs: 5 } })
      ),
      errorCode('timeout')
    );
    assert.deepEqual(await readdir(temporary), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('rejects undeclared TS scrambling and encrypted fMP4 sample entries', async () => {
  const { root, temporary } = await setup();
  const box = (type: string, payload: Buffer) => {
    const header = Buffer.alloc(8);
    header.writeUInt32BE(8 + payload.length);
    header.write(type, 4, 'ascii');
    return Buffer.concat([header, payload]);
  };
  try {
    const ts = Buffer.alloc(188 * 3);
    for (let i = 0; i < ts.length; i += 188) {
      ts[i] = 0x47;
      ts[i + 3] = 0x90;
    }
    await assert.rejects(
      packageFiniteHlsVod(
        options(temporary, async (url, opt) =>
          opt.kind === 'playlist'
            ? playlist(url, media('a.ts'))
            : { finalUrl: url.href, body: ts }
        )
      ),
      errorCode('invalid-media')
    );
    const track = box(
      'trak',
      box(
        'mdia',
        box(
          'minf',
          box(
            'stbl',
            box(
              'stsd',
              Buffer.concat([Buffer.alloc(8), box('encv', Buffer.alloc(8))])
            )
          )
        )
      )
    );
    const init = Buffer.concat([
      box('ftyp', Buffer.alloc(4)),
      box('moov', track),
    ]);
    await assert.rejects(
      packageFiniteHlsVod(
        options(temporary, async (url, opt) => {
          if (opt.kind === 'playlist')
            return playlist(
              url,
              '#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:1,\na.m4s\n#EXT-X-ENDLIST\n'
            );
          assert.equal(opt.kind, 'init');
          return { finalUrl: url.href, body: init };
        })
      ),
      errorCode('invalid-media')
    );
    assert.deepEqual(await readdir(temporary), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('does not publish an output cut short by the file budget or misleading duration', async () => {
  const { root, temporary } = await setup();
  try {
    const dir = await generated(root, 'mpegts', true);
    let inaccurateDuration = false;
    const fetch: VerifiedHlsFetcher = async (url, opt) => {
      if (opt.kind === 'playlist' && inaccurateDuration)
        return playlist(
          url,
          '#EXTM3U\n#EXT-X-TARGETDURATION:5\n#EXTINF:5,\npart0.ts\n#EXTINF:5,\npart1.ts\n#EXT-X-ENDLIST\n'
        );
      return {
        finalUrl: url.href,
        body: await readFile(join(dir, basename(url.pathname))),
      };
    };
    await assert.rejects(
      packageFiniteHlsVod(
        options(temporary, fetch, {
          limits: { ...limits, maxOutputBytes: 1024 },
        })
      ),
      (error: unknown) =>
        error instanceof HlsDownloadError &&
        ['remux', 'verify'].includes(error.code)
    );
    assert.deepEqual(await readdir(temporary), []);
    inaccurateDuration = true;
    await assert.rejects(
      packageFiniteHlsVod(options(temporary, fetch)),
      errorCode('verify')
    );
    assert.deepEqual(await readdir(temporary), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
