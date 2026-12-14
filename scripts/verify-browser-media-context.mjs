/** Controlled browser regression: no third-party sources, credentials or requests.
 * Usage: node scripts/verify-browser-media-context.mjs /absolute/path/to/chromium
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, isAbsolute } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const binary = process.argv[2];
assert(binary && isAbsolute(binary), 'Pass an installed Chromium executable');
const fixture = spawnSync(
  'ffmpeg',
  [
    '-v',
    'error',
    '-nostdin',
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=160x96:rate=12',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:sample_rate=48000',
    '-t',
    '3',
    '-c:v',
    'libx264',
    '-threads:v',
    '1',
    '-c:a',
    'aac',
    '-movflags',
    'frag_keyframe+empty_moov',
    '-f',
    'mp4',
    'pipe:1',
  ],
  { timeout: 15000, maxBuffer: 1024 * 1024 }
);
assert.equal(fixture.status, 0, fixture.stderr?.toString());
const bytes = fixture.stdout;
const root = await mkdtemp(join(tmpdir(), 'venaryo-browser-context-'));
const counts = {
  redirects: 0,
  direct: 0,
  embeddedRefusals: 0,
  open: 0,
  sameOrigin: 0,
};
let browser, socket, playerOrigin, mediaOrigin;
let stderr = '';
const servers = [];
function start(handler) {
  const server = createServer(handler);
  servers.push(server);
  server.listen(0, '127.0.0.1');
  return once(server, 'listening').then(
    () => 'http://127.0.0.1:' + server.address().port
  );
}
function media(req, res) {
  const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
  const start = range ? Number(range[1]) : 0;
  const end = range?.[2]
    ? Math.min(bytes.length, Number(range[2]) + 1)
    : bytes.length;
  if (start >= end) {
    res.writeHead(416, { 'Content-Range': 'bytes */' + bytes.length }).end();
    return;
  }
  res.writeHead(range ? 206 : 200, {
    'Content-Type': 'video/mp4',
    'Accept-Ranges': 'bytes',
    'Content-Length': end - start,
    'Cache-Control': 'no-store',
    ...(range && {
      'Content-Range': `bytes ${start}-${end - 1}/${bytes.length}`,
    }),
  });
  res.end(bytes.subarray(start, end));
}
async function eventually(fn, ms = 10000) {
  const until = performance.now() + ms;
  while (performance.now() < until) {
    const value = await fn();
    if (value) return value;
    await delay(100);
  }
  throw Error('Fixture condition timed out');
}
try {
  mediaOrigin = await start((req, res) => {
    if (req.url === '/issuer' || req.url === '/open-issuer') {
      counts.redirects++;
      res
        .writeHead(302, {
          Location: req.url === '/issuer' ? '/edge' : '/open-media',
        })
        .end();
    } else if (req.url === '/edge') {
      counts.redirects++;
      res.writeHead(307, { Location: '/media' }).end();
    } else if (req.url === '/media') {
      // Synthetic origin policy: reproduce the distinction, not a real
      // provider's policy. No origin checks are bypassed by the application.
      if (
        req.headers['sec-fetch-dest'] === 'video' &&
        req.headers.referer?.startsWith(playerOrigin + '/')
      ) {
        counts.embeddedRefusals++;
        res.writeHead(410).end();
      } else {
        counts.direct++;
        media(req, res);
      }
    } else if (req.url === '/open-media') {
      counts.open++;
      media(req, res);
    } else res.writeHead(404).end();
  });
  playerOrigin = await start((req, res) => {
    if (req.url === '/fixture.mp4') {
      counts.sameOrigin++;
      media(req, res);
      return;
    }
    const source =
      req.url === '/embedded-refusal'
        ? mediaOrigin + '/issuer'
        : req.url === '/embedded-open'
          ? mediaOrigin + '/open-issuer'
          : req.url === '/same-origin'
            ? '/fixture.mp4'
            : undefined;
    if (!source) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, {
      'Content-Type': 'text/html',
      'Cache-Control': 'no-store',
    });
    res.end(
      `<!doctype html><video controls muted autoplay playsinline src="${source}"></video>`
    );
  });
  browser = spawn(
    binary,
    [
      '--headless',
      '--remote-debugging-port=0',
      '--user-data-dir=' + root,
      '--no-first-run',
      '--disable-background-networking',
      '--disable-dev-shm-usage',
      '--mute-audio',
      '--autoplay-policy=no-user-gesture-required',
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] }
  );
  browser.stderr.on('data', (c) => {
    stderr = (stderr + c.toString()).slice(-4000);
  });
  const port = await eventually(async () => {
    if (browser.exitCode !== null || browser.signalCode !== null)
      throw Error('Chromium exited: ' + stderr);
    try {
      return Number(
        (await readFile(join(root, 'DevToolsActivePort'), 'utf8')).split(
          '\n'
        )[0]
      );
    } catch {
      return undefined;
    }
  });
  const pages = await (
    await fetch('http://127.0.0.1:' + port + '/json/list')
  ).json();
  const page = pages.find((p) => p.type === 'page');
  assert(page?.webSocketDebuggerUrl);
  socket = new WebSocket(page.webSocketDebuggerUrl);
  await once(socket, 'open');
  let id = 0;
  const pending = new Map();
  socket.addEventListener('message', (event) => {
    const data = JSON.parse(event.data);
    const handler = pending.get(data.id);
    if (handler) {
      pending.delete(data.id);
      handler(data);
    }
  });
  async function cdp(method, params = {}) {
    const call = ++id;
    const answer = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(call);
        reject(Error('CDP timeout: ' + method));
      }, 5000);
      pending.set(call, (data) => {
        clearTimeout(timer);
        resolve(data);
      });
      socket.send(JSON.stringify({ id: call, method, params }));
    });
    assert(!answer.error, JSON.stringify(answer.error));
    return answer.result;
  }
  async function evaluate(expression) {
    const answer = await cdp('Runtime.evaluate', {
      expression,
      returnByValue: true,
    });
    return answer?.result?.value;
  }
  async function check(url, expectedPath, shouldPlay) {
    await cdp('Page.navigate', { url });
    const result = await eventually(async () => {
      const state = await evaluate(`(() => {
        if (location.pathname !== ${JSON.stringify(expectedPath)}) return null;
        const v = document.querySelector('video');
        if (!v) return null;
        if (!v.error && v.paused && !v.ended) { v.muted=true; v.play().catch(()=>{}); }
        return { time:v.currentTime, width:v.videoWidth, height:v.videoHeight, error:v.error?.code ?? 0, ready:v.readyState };
      })()`);
      if (!state) return;
      if (shouldPlay && state.error)
        throw Error('Unexpected browser media error: ' + JSON.stringify(state));
      return shouldPlay
        ? state.time > 0.5 && state.width === 160
          ? state
          : undefined
        : state.error
          ? state
          : undefined;
    }, 15000);
    if (!shouldPlay) {
      console.log(JSON.stringify({ scenario: expectedPath, ...result }));
      return;
    }
    await evaluate(`(() => {const v=document.querySelector('video');
      v.pause();v.currentTime=1.5;return true;})()`);
    await eventually(async () => {
      const v = await evaluate(`(() => {const v=document.querySelector('video');
        return {time:v.currentTime,seeking:v.seeking,error:v.error?.code ?? 0};})()`);
      if (v?.error) throw Error('Seek failed');
      return v && !v.seeking && Math.abs(v.time - 1.5) < 0.15;
    });
    await evaluate(
      `(() => {document.querySelector('video').play().catch(()=>{});return true;})()`
    );
    const resumed = await eventually(async () => {
      const v = await evaluate(`(() => {const v=document.querySelector('video');
        return {time:v.currentTime,error:v.error?.code ?? 0,ready:v.readyState};})()`);
      if (v?.error) throw Error('Playback after seek failed');
      return v && v.time > 2.0 ? v : undefined;
    });
    console.log(
      JSON.stringify({
        scenario: expectedPath,
        ...result,
        seek: 1.5,
        resumed: resumed.time,
      })
    );
  }
  await check(mediaOrigin + '/issuer', '/media', true);
  await check(playerOrigin + '/embedded-refusal', '/embedded-refusal', false);
  await check(playerOrigin + '/embedded-open', '/embedded-open', true);
  await check(playerOrigin + '/same-origin', '/same-origin', true);
  assert(
    counts.redirects >= 5 &&
      counts.embeddedRefusals > 0 &&
      counts.direct > 0 &&
      counts.open > 0 &&
      counts.sameOrigin > 0
  );
  console.log(JSON.stringify({ result: 'browser fixture passed', counts }));
} finally {
  socket?.close();
  if (browser && browser.exitCode === null && browser.signalCode === null) {
    browser.kill('SIGTERM');
    await Promise.race([once(browser, 'exit'), delay(2000)]);
    if (browser.exitCode === null && browser.signalCode === null) {
      browser.kill('SIGKILL');
      await once(browser, 'exit');
    }
  }
  for (const server of servers) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
  await rm(root, { recursive: true, force: true });
}
