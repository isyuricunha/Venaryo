import { chromium } from '../../../demo/node_modules/playwright-core/index.mjs';
import http from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { extname, resolve } from 'node:path';
import assert from 'node:assert/strict';
const dist = resolve('packages/web/dist');
const bytes = readFileSync(process.env.MEDIA);
const fixture = 'fixture';
const user = {
  Id: 'viewer',
  Name: 'Viewer',
  ServerId: 'server',
  Policy: { EnableMediaPlayback: true },
  Configuration: {},
};
const item = {
  Id: fixture,
  Name: 'Recovery',
  Type: 'Movie',
  MediaType: 'Video',
  RunTimeTicks: 650000000,
  UserData: { PlaybackPositionTicks: 0 },
  ImageTags: {},
};
const mode = process.argv[2] ?? 'recover';
assert.ok(
  ['recover', 'manual', 'disabled', 'pause', 'opening', 'late'].includes(mode)
);
let first = 0;
const videos = [];
const errors = [];
let full = 0;
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, origin);
  const path = url.pathname.endsWith('/stream')
    ? '/media/' + url.searchParams.get('MediaSourceId') + '.webm'
    : url.pathname.replace(/^\/(?:jellyfin\/web|jellyfin-web)/, '');
  const file = resolve(dist, '.' + path);
  if (file.startsWith(dist + '/') && existsSync(file) && !path.endsWith('/')) {
    res.setHeader(
      'content-type',
      {
        '.html': 'text/html',
        '.js': 'text/javascript',
        '.css': 'text/css',
        '.woff2': 'font/woff2',
      }[extname(file)] || 'application/octet-stream'
    );
    return res.end(readFileSync(file));
  }
  if (path.endsWith('.vtt')) {
    res.setHeader('content-type', 'text/vtt');
    return res.end('WEBVTT\n\n00:00.000 --> 00:55.000\nRecovery fixture\n');
  }
  if (path.startsWith('/media/')) {
    const start = Number(req.headers.range?.match(/bytes=(\d+)/)?.[1] || 0);
    if (req.headers['sec-fetch-dest'] === 'video' && videos.at(-1) !== path) {
      videos.push(path);
      console.log(mode, path);
    }
    res.writeHead(206, {
      'Content-Range':
        'bytes ' + start + '-' + (bytes.length - 1) + '/' + bytes.length,
      'Accept-Ranges': 'bytes',
      'Content-Length': bytes.length - start,
      'Content-Type': 'video/webm',
      'Cache-Control': 'no-store',
    });
    res.flushHeaders();
    if (
      start > bytes.length - 500000 ||
      req.headers['sec-fetch-dest'] !== 'video'
    )
      return res.end(bytes.subarray(start));
    if (
      mode !== 'opening' &&
      path === '/media/one.webm' &&
      (!first || Date.now() - first < 10000)
    ) {
      first ||= Date.now();
      return res.write(bytes.subarray(start, 220000));
    }
    if (path !== '/media/three.webm') return;
    return res.end(bytes.subarray(start));
  }
  let raw = '';
  for await (const chunk of req) raw += chunk;
  let value = { Items: [], TotalRecordCount: 0 };

  if (/PlaybackInfo/i.test(path)) {
    const body = JSON.parse(raw || '{}');
    const fields =
      body.MediaSourceFields || url.searchParams.get('MediaSourceFields');

    if (!fields && !body.MediaSourceId) {
      full++;
      if (mode === 'late')
        await new Promise((resolve) => setTimeout(resolve, 3500));
    }
    const sources = ['one', 'two', 'three'].map((Id) => ({
      Id,
      Name: Id,
      Type: 'Default',
      Path: origin + '/media/' + Id + '.webm',
      // All three fixtures are the same 65-second representation.
      RunTimeTicks: item.RunTimeTicks,
      VenaryoSourceRuntimeVerified: true,
      ...(!fields && {
        Container: 'webm',
        Protocol: 'Http',
        IsRemote: true,
        SupportsDirectPlay: true,
        SupportsTranscoding: false,
        MediaStreams: [
          { Index: 0, Type: 'Video', Codec: 'vp9', Width: 320, Height: 180 },
          {
            Index: 1,
            Type: 'Audio',
            Codec: 'opus',
            Language: 'por',
            Channels: 1,
          },
          ...['eng', 'por'].map((Language, n) => ({
            Index: Id === 'one' ? 2 + n : 3 - n,
            Type: 'Subtitle',
            Codec: 'vtt',
            Language,
            IsExternal: true,
            DeliveryMethod: 'External',
            DeliveryUrl: '/Subs/' + Id + '/' + Language + '/Stream.vtt',
          })),
        ],
      }),
    }));
    value = {
      PlaySessionId: 'session',
      MediaSources: sources.filter(
        (s) => !body.MediaSourceId || s.Id === body.MediaSourceId
      ),
    };
  } else if (/\/Users\/(Me|viewer)$/i.test(path)) value = user;
  else if (path.endsWith('/Items'))
    value = { Items: [item], TotalRecordCount: 1 };
  else if (/\/Items\/fixture$/i.test(path)) value = item;
  else if (/\/System\/Info/i.test(path))
    value = { Id: 'server', ServerName: 'Fixture', Version: '12.0.0' };
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify(value));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const origin = 'http://127.0.0.1:' + server.address().port;
const browser = await chromium.launch({
  args: ['--autoplay-policy=no-user-gesture-required'],
});
try {
  const page = await browser.newPage({ locale: 'pt-BR' });
  await page.routeWebSocket('**/socket*', () => {});
  page.on('pageerror', (err) => errors.push(err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') console.log(msg.text().slice(0, 160));
  });
  await page.addInitScript(() =>
    localStorage.setItem(
      'jellyfin_credentials',
      JSON.stringify({
        Servers: [
          {
            Id: 'server',
            ManualAddress: location.origin + '/jellyfin',
            UserId: 'viewer',
            AccessToken: 'fixture',
            DateLastAccessed: Date.now(),
            LastConnectionMode: 2,
          },
        ],
      })
    )
  );
  if (mode === 'disabled')
    await page.addInitScript(() =>
      localStorage.setItem('aiostreams-web-failover', 'false')
    );
  await page.addInitScript(() => {
    window.events = [];
    document.addEventListener(
      'playing',
      (e) => {
        if (e.target instanceof HTMLVideoElement)
          window.events.push({
            id: new URL(e.target.currentSrc).searchParams.get('MediaSourceId'),
            time: e.target.currentTime,
          });
      },
      true
    );
  });
  await page.goto(
    origin +
      '/jellyfin/web/index.html#/play/fixture?source=' +
      (mode === 'manual' ? 'one' : '') +
      (mode === 'opening' ? '&start=7000' : '')
  );

  const sample = () =>
    page.evaluate(() => {
      const el = [...document.querySelectorAll('video')].find(
        (v) => v.currentSrc
      );
      if (!el) return null;
      const q = el.getVideoPlaybackQuality();
      return {
        id: new URL(el.currentSrc).searchParams.get('MediaSourceId'),
        time: el.currentTime,
        rate: el.playbackRate,
        frames: q.totalVideoFrames - q.droppedVideoFrames,
        audio: el.webkitAudioDecodedByteCount,
        paused: el.paused,
        subtitle: Array.from(el.querySelectorAll('track')).find(
          (t) => t.track.mode === 'showing'
        )?.srclang,
      };
    });
  const control = (action) =>
    page.evaluate((action) => {
      const v = [...document.querySelectorAll('video')].find(
        (v) => v.currentSrc
      );
      if (action === 'play') void v.play();
      if (action === 'pause') v.pause();
      if (action === 'speed') v.playbackRate = 1.25;
      if (action === 'seek') v.currentTime = 18;
    }, action);
  let position = 0;
  let speed = false;
  let paused = false;
  let done = false;
  for (let i = 0; i < 180; i++) {
    await page.waitForTimeout(500);
    const v = await sample();
    if (!v) continue;
    if (['manual', 'disabled'].includes(mode) && v.paused && !speed)
      await control('play');
    if (v.id === 'one' && v.time > 0.2 && mode !== 'opening') {
      if (!speed) {
        if (mode === 'recover') {
          for (let n = 0; n < 3 && (await sample()).subtitle !== 'por'; n++) {
            await page.keyboard.press('Shift+c');
            await page.waitForTimeout(100);
          }
          assert.equal((await sample()).subtitle, 'por');
          console.log('Selected Portuguese subtitles');
        }
        await control('speed');
        speed = true;
      }
      position = Math.max(position, v.time);
      if (mode === 'pause' && !paused) {
        await control('pause');
        paused = true;
      }
    }
    if (mode === 'late' && full && !paused) {
      await control('pause');
      paused = true;
    }
    if (
      (mode === 'late' && paused) ||
      (['pause', 'manual', 'disabled'].includes(mode) && i > 54)
    ) {
      await page.waitForTimeout(4500);
      assert.deepEqual(videos, ['/media/one.webm']);
      assert.ok(speed);
      if (mode !== 'late') assert.equal(full, 0);
      if (['pause', 'late'].includes(mode)) assert.ok((await sample()).paused);
      console.log('PASS', mode, position);
      done = true;
      break;
    }
    if (v.id === 'three' && v.frames > 8 && !v.paused) {
      const events = await page.evaluate(() => window.events);
      const resumed = events.find((e) => e.id === 'three');
      if (!resumed) continue;
      assert.deepEqual(videos, [
        '/media/one.webm',
        '/media/two.webm',
        '/media/three.webm',
      ]);
      assert.ok(full > 0);
      assert.equal(v.rate, mode === 'opening' ? 1 : 1.25);
      if (mode !== 'opening') assert.ok(position > 1);
      const expected = mode === 'opening' ? 7 : position;
      assert.ok(
        Math.abs(resumed.time - expected) < 0.35,
        JSON.stringify({ events, expected })
      );
      await page.waitForTimeout(2000);
      const later = await sample();
      if (mode === 'recover') assert.equal(later.subtitle, 'por');
      assert.ok(
        later.time > v.time + 1 &&
          later.frames > v.frames + 15 &&
          later.audio > v.audio
      );
      await control('seek');
      await page.waitForTimeout(1500);
      const seek = await sample();
      assert.ok(seek.time > 18 && !seek.paused);
      console.log('PASS', mode, {
        expected,
        resumed: resumed.time,
        later,
        seek: seek.time,
      });
      done = true;
      break;
    }
  }
  assert.deepEqual(errors, []);
  assert.ok(done, 'Playback did not recover');
} finally {
  await browser.close();
  server.closeAllConnections();
  server.close();
}
