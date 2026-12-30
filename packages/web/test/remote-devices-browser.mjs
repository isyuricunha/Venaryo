/** Built UI + local synthetic HTTP acceptance. No external requests.
 * PLAYWRIGHT_CORE=/path/to/index.mjs CHROMIUM_PATH=/path/to/chrome node test/remote-devices-browser.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync, existsSync, realpathSync } from 'node:fs';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { dirname, extname, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const { chromium } = await import(
  pathToFileURL(process.env.PLAYWRIGHT_CORE).href
);
const dist = realpathSync(
  resolve(dirname(fileURLToPath(import.meta.url)), '../dist')
);
const mime = {
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
};
const movie = {
  Id: 'movie',
  Type: 'Movie',
  Name: 'Synthetic feature',
  ProductionYear: 2020,
  PremiereDate: '2020-01-01',
  Overview: 'Synthetic fixture.',
  RunTimeTicks: 72000000000,
  UserData: { Played: false, PlaybackPositionTicks: 1234500000 },
};
const owned = (id, name, device, user = 'A', more = {}) => ({
  Id: id,
  UserId: user,
  UserName: user,
  DeviceName: name,
  DeviceId: device,
  Client: 'Synthetic client',
  SupportsRemoteControl: true,
  SupportsMediaControl: true,
  PlayableMediaTypes: ['Video'],
  ...more,
});
const pausedMovie = {
  NowPlayingItem: movie,
  PlayState: { IsPaused: true, PositionTicks: 1234500000 },
  LastPlaybackCheckIn: new Date().toISOString(),
};
const current = owned('here', 'Current A', 'current-a');
const tv = owned('tv', 'Living room TV', 'tv-a', 'A', pausedMovie);
let tablet = owned('tablet', 'Tablet A', 'tablet-a');
const recent = owned('recent', 'Recent A', 'recent-a', 'A', {
  SupportsRemoteControl: false,
});
const foreign = owned(
  'foreign',
  'UNRELATED_DEVICE_SENTINEL',
  'foreign-device',
  'Z',
  pausedMovie
);
const currentB = owned('here-b', 'Current B', 'current-b', 'B');
let tvOnline = true,
  failNextPlay = true,
  failRemoteList = false;
let legacyNative = false;
let rolledBack = false;
let holdNextActivity = false;
let releaseHeldActivity = null;
let fallbackCalls = 0;
let proofCalls = 0;
let activeLists = 0;
let hang = null;
const posts = [];

const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const path = url.pathname;
  const json = (value, status = 200) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(value));
  };
  if (path === '/jellyfin/web/' || path === '/jellyfin/web') {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    return res.end(readFileSync(resolve(dist, 'index.html')));
  }
  if (path.startsWith('/jellyfin-web/')) {
    const file = resolve(dist, '.' + path.slice(13));
    if (file.startsWith(dist + sep) && existsSync(file)) {
      res.writeHead(200, {
        'Content-Type': mime[extname(file)] || 'application/octet-stream',
      });
      return res.end(readFileSync(file));
    }
    return json({}, 404);
  }
  const auth = String(req.headers.authorization ?? '');
  const token = String(
    req.headers['x-emby-token'] ??
      req.headers['x-mediabrowser-token'] ??
      url.searchParams.get('api_key') ??
      ''
  );
  const user =
    token.includes('fixture-B') || auth.includes('fixture-B') ? 'B' : 'A';
  if (path.endsWith('/System/Info/Public'))
    return json({
      Id: 'QA',
      ServerName: 'Synthetic Venaryo',
      StartupWizardCompleted: true,
      aiostreams: {
        features: {
          history: 1,
          viewerSessions: 1,
          ...(!legacyNative && { scopedDeviceSessions: 1 }),
        },
      },
    });
  if (path.endsWith('/Users/Me'))
    return json({
      Id: user,
      Name: user,
      ServerId: 'QA',
      Policy: { EnableMediaPlayback: true },
      Configuration: {},
    });
  if (path.endsWith('/Access')) return json({ reason: null });
  if (path.endsWith('/AIOStreams/Users') || path.endsWith('/Users/Public'))
    return json([]);
  if (path.endsWith('/AIOStreams/Activity'))
    return json({ users: [], sessions: [foreign] });
  if (path.endsWith('/AIOStreams/History'))
    return json({ items: [], cursor: null });
  if (path.endsWith('/Venaryo/DeviceSessions') || path.endsWith('/Sessions')) {
    const proof = path.endsWith('/Venaryo/DeviceSessions');
    const remote = url.searchParams.has('ControllableByUserId');
    if (proof) {
      proofCalls++;
      if (legacyNative || rolledBack)
        return json({ Message: 'Old server endpoint missing' }, 404);
    } else {
      fallbackCalls++;
      if (!remote) activeLists++;
      if (!remote) return json([foreign]);
    }
    if (remote && failRemoteList)
      return json({ Message: 'Synthetic offline' }, 503);
    const sessions =
      user === 'B'
        ? [currentB]
        : [
            current,
            ...(tvOnline ? [tv] : []),
            legacyNative || rolledBack
              ? {
                  ...tablet,
                  ...pausedMovie,
                  NowPlayingItem: {
                    ...movie,
                    Id: 'other-profile-movie',
                    Name: 'CROSS_PROFILE_MOVIE_SENTINEL',
                  },
                }
              : tablet,
            ...(remote ? [] : [recent]),
          ];
    if (proof && !remote && holdNextActivity) {
      holdNextActivity = false;
      // The authenticated response was produced before rollback, but will be
      // delivered after the other query observes loss of authority.
      const delayed = sessions.map((session) =>
        session.Id === 'tablet'
          ? {
              ...session,
              ...pausedMovie,
              NowPlayingItem: { ...movie, Name: 'DELAYED_VERIFIED_SENTINEL' },
            }
          : session
      );
      releaseHeldActivity = () => json({ version: 1, sessions: delayed });
      return;
    }
    if (proof) return json({ version: 1, sessions });
    return json(sessions);
  }
  if (
    req.method === 'POST' &&
    /\/Sessions\/[^/]+\/Playing(?:\/\w+)?$/.test(path)
  ) {
    posts.push({ user, path, query: Object.fromEntries(url.searchParams) });
    if (path.endsWith('/tablet/Playing')) {
      if (hang) {
        if (hang === 'accepted') tablet = { ...tablet, ...pausedMovie };
        hang = null;
        // Simulate a request with no acknowledgement; the browser must abort.
        return;
      }
      if (failNextPlay) {
        failNextPlay = false;
        return json({ Message: 'Synthetic target revoked' }, 404);
      }
      tablet = { ...tablet, ...pausedMovie };
    }
    res.writeHead(204);
    return res.end();
  }
  if (path.includes('/DisplayPreferences/'))
    return json({ CustomPrefs: { saved: '1' } });
  if (path.endsWith('/Items') && url.searchParams.has('Ids'))
    return json({ Items: [movie] });
  if (path.includes('/Branding/') || path.includes('/Images/')) {
    res.writeHead(200, { 'Content-Type': 'image/svg+xml' });
    return res.end(
      '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="90"><rect width="160" height="90" fill="#34343a"/></svg>'
    );
  }
  if (req.method === 'POST') {
    res.writeHead(204);
    return res.end();
  }
  return json({ Items: [], TotalRecordCount: 0 });
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = 'http://127.0.0.1:' + server.address().port;
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH,
  headless: true,
  args: ['--no-sandbox', '--disable-background-networking'],
});

async function client(user, width) {
  const context = await browser.newContext({
    viewport: { width, height: 760 },
    locale: 'pt-BR',
    serviceWorkers: 'block',
    reducedMotion: 'reduce',
  });
  await context.route('**/*', (route) =>
    new URL(route.request().url()).origin === origin ||
    route.request().url().startsWith('data:')
      ? route.continue()
      : route.abort()
  );
  await context.addInitScript(
    ({ origin, user }) => {
      localStorage.setItem(
        'aiostreams-web-device',
        JSON.stringify('current-' + user.toLowerCase())
      );
      localStorage.setItem(
        'jellyfin_credentials',
        JSON.stringify({
          Servers: [
            {
              Id: 'QA',
              ManualAddress: origin + '/jellyfin',
              UserId: user,
              AccessToken: 'fixture-' + user,
              DateLastAccessed: 0,
              LastConnectionMode: 2,
            },
          ],
        })
      );
    },
    { origin, user }
  );
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.routeWebSocket('**/*', () => {});
  await page.goto(origin + '/jellyfin/web/#/history');
  const card = (name) =>
    page.locator('[data-ui=own-device]').filter({ hasText: name });
  const dialog = page.locator('[data-name=remote][role=dialog]');
  return { context, page, errors, card, dialog };
}
async function rollbackRace() {
  // Keep a real pre-rollback response outstanding across another poll's
  // revocation, then release it after the redacted fallback is visible.
  tablet = { ...tablet, ...pausedMovie };
  const rollback = await client('A', 1280);
  await rollback
    .card('Tablet A')
    .getByText(movie.Name, { exact: true })
    .waitFor();
  await rollback.card('Tablet A').getByRole('button').click();
  await rollback.dialog.locator('[data-ui=remote]').waitFor();
  holdNextActivity = true;
  const deadline = Date.now() + 22000;
  while (!releaseHeldActivity && Date.now() < deadline)
    await new Promise((resolve) => setTimeout(resolve, 50));
  assert(
    releaseHeldActivity,
    'Activity response must be outstanding before rollback'
  );
  const beforeProof = proofCalls;
  const beforeFallback = fallbackCalls;
  rolledBack = true;
  await rollback.dialog
    .getByText(/Atualize o servidor|Playback details require a server update/)
    .waitFor({ timeout: 12000 });
  assert(proofCalls > beforeProof && fallbackCalls > beforeFallback);
  assert.equal(await rollback.dialog.locator('[data-ui=remote]').count(), 0);
  assert.equal(
    await rollback.page
      .getByText('CROSS_PROFILE_MOVIE_SENTINEL', { exact: true })
      .count(),
    0
  );
  assert.equal(
    await rollback
      .card('Tablet A')
      .getByText(movie.Name, { exact: true })
      .count(),
    0
  );
  const delayed = rollback.page.waitForResponse(
    (response) =>
      response.url().includes('/Venaryo/DeviceSessions') &&
      response.url().includes('ActiveWithinSeconds') &&
      response.status() === 200
  );
  releaseHeldActivity();
  releaseHeldActivity = null;
  await (await delayed).finished();
  await rollback.page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve))
      )
  );
  assert.equal(
    await rollback.page
      .getByText('DELAYED_VERIFIED_SENTINEL', { exact: true })
      .count(),
    0
  );
  assert.equal(
    await rollback.page
      .locator('[data-ui=own-device] [role=progressbar]')
      .count(),
    0
  );
  assert.equal(await rollback.dialog.locator('[data-ui=remote]').count(), 0);
  assert.deepEqual(rollback.errors, []);
  await rollback.context.close();
  rolledBack = false;
}

try {
  if (process.env.REMOTE_DEVICES_ROLLBACK_ONLY === '1') {
    await rollbackRace();
    console.log(
      'PASS: late authenticated Activity proof stayed hidden after remote detected rollback.'
    );
  } else {
    const a = await client('A', 1366);
    await a.card('Current A').waitFor();
    await a.card('Living room TV').waitFor();
    await a.card('Tablet A').waitFor();
    await a.card('Recent A').waitFor();
    assert.equal(
      await a.page
        .getByText('UNRELATED_DEVICE_SENTINEL', { exact: true })
        .count(),
      0
    );
    assert.equal(await a.card('Current A').getByRole('button').count(), 0);
    assert.equal(await a.card('Recent A').getByRole('button').count(), 0);
    await a.card('Living room TV').getByRole('button').click();
    await a.dialog.locator('[data-ui=remote]').waitFor();
    const unpause = a.page.waitForResponse((res) =>
      res.url().includes('/tv/Playing/Unpause')
    );
    await a.dialog.getByRole('button', { name: /^(Reproduzir|Play)$/ }).click();
    await unpause;
    assert(
      posts.some(
        (p) => p.user === 'A' && p.path.endsWith('/tv/Playing/Unpause')
      )
    );
    tvOnline = false;
    await a.dialog
      .getByText(/não está mais conectado|no longer connected/i)
      .waitFor({ timeout: 12000 });
    assert.equal(await a.dialog.locator('[data-ui=remote]').count(), 0);
    await a.page.keyboard.press('Escape');
    await a.dialog.waitFor({ state: 'hidden' });

    await a.page.goto(origin + '/jellyfin/web/#/item/movie');
    await a.page.getByText(movie.Name, { exact: true }).first().waitFor();
    const button = a.page
      .locator('button[data-ui=item-action][data-name=play-on]')
      .last();
    if (!(await button.isVisible()))
      await a.page.locator('button[data-name=more]').first().click();
    await button.click();
    const target = a.dialog.getByRole('button', { name: /Tablet A/ });
    await target.waitFor();
    const first = a.page.waitForResponse((r) =>
      r.url().includes('/tablet/Playing')
    );
    await target.click();
    assert.equal((await first).status(), 404);
    const retry = a.page.waitForResponse((r) =>
      r.url().includes('/tablet/Playing')
    );
    await target.click();
    assert.equal((await retry).status(), 204);
    await a.dialog.locator('[data-ui=remote]').waitFor();
    const plays = posts.filter((p) => p.path.endsWith('/tablet/Playing'));
    assert.equal(plays.length, 2);
    for (const p of plays) {
      assert.equal(p.query.playCommand, 'PlayNow');
      assert.equal(p.query.itemIds, movie.Id);
      assert.equal(
        p.query.startPositionTicks,
        String(movie.UserData.PlaybackPositionTicks)
      );
    }
    assert.deepEqual(a.errors, []);
    await a.context.close();

    await rollbackRace();

    // The old feature flag must never issue a history-bearing Sessions request.
    legacyNative = true;
    const activeBefore = activeLists;
    const legacy = await client('A', 390);
    await legacy.card('Current A').waitFor();
    await legacy.card('Tablet A').waitFor();
    assert.equal(activeLists, activeBefore);
    assert.equal(
      await legacy.page
        .getByText('UNRELATED_DEVICE_SENTINEL', { exact: true })
        .count(),
      0
    );
    assert.equal(
      await legacy.page
        .getByText('CROSS_PROFILE_MOVIE_SENTINEL', { exact: true })
        .count(),
      0
    );
    assert.equal(
      await legacy.card('Tablet A').getByRole('progressbar').count(),
      0
    );
    await legacy.card('Tablet A').getByRole('button').click();
    await legacy.dialog
      .getByText(/Atualize o servidor|Playback details require a server update/)
      .waitFor();
    assert.equal(
      await legacy.dialog
        .getByText('CROSS_PROFILE_MOVIE_SENTINEL', { exact: true })
        .count(),
      0
    );
    assert.equal(await legacy.dialog.locator('[data-ui=remote]').count(), 0);
    await legacy.page.keyboard.press('Escape');
    await legacy.dialog.waitFor({ state: 'hidden' });
    const lTarget = await openSend(legacy);
    const safeSend = legacy.page.waitForResponse((r) =>
      r.url().includes('/tablet/Playing')
    );
    await lTarget.click();
    assert.equal((await safeSend).status(), 204);
    await legacy.dialog
      .getByText(/Atualize o servidor|Playback details require a server update/)
      .waitFor();
    assert.equal(
      await legacy.dialog
        .getByText('CROSS_PROFILE_MOVIE_SENTINEL', { exact: true })
        .count(),
      0
    );
    await legacy.context.close();
    legacyNative = false;

    async function openSend(client) {
      await client.page.goto(origin + '/jellyfin/web/#/item/movie');
      await client.page
        .getByText(movie.Name, { exact: true })
        .first()
        .waitFor();
      const button = client.page
        .locator('button[data-ui=item-action][data-name=play-on]')
        .last();
      if (!(await button.isVisible()))
        await client.page.locator('button[data-name=more]').first().click();
      await button.click();
      await client.dialog.getByRole('button', { name: /Tablet A/ }).waitFor();
      return client.dialog.getByRole('button', { name: /Tablet A/ });
    }

    // No response although target accepted it. Deadline restores the list, and
    // the fresh matching reported playback opens controls without another POST.
    tablet = owned('tablet', 'Tablet A', 'tablet-a');
    hang = 'accepted-unreported';
    const h = await client('A', 1366);
    const hTarget = await openSend(h);
    const postCount = posts.length;
    await hTarget.click();
    await h.dialog
      .getByRole('alert')
      .filter({ hasText: /confirmar|confirm/i })
      .waitFor({ timeout: 21000 });
    assert.equal(await hTarget.isEnabled(), true);
    await hTarget.click();
    await h.dialog
      .getByRole('group', { name: /Confirmar reenvio|Confirm resend/ })
      .waitFor();
    failNextPlay = true;
    const failedResend = h.page.waitForResponse((r) =>
      r.url().includes('/tablet/Playing')
    );
    await h.dialog
      .getByRole('button', { name: /^(Enviar novamente|Send again)$/ })
      .click();
    assert.equal((await failedResend).status(), 404);
    await hTarget.click();
    await h.dialog
      .getByRole('group', { name: /Confirmar reenvio|Confirm resend/ })
      .waitFor();
    assert.equal(
      posts.length,
      postCount + 2,
      'rejected resend must preserve first unknown command; third click cannot send'
    );
    // First command is now reported. Return to controls, not a third POST.
    tablet = {
      ...tablet,
      ...pausedMovie,
      LastPlaybackCheckIn: new Date().toISOString(),
    };
    await h.dialog
      .getByRole('button', { name: /Tablet A.*Synthetic feature/ })
      .waitFor({ timeout: 12000 });
    await hTarget.click();
    await h.dialog.locator('[data-ui=remote]').waitFor();
    assert.equal(
      posts.length,
      postCount + 2,
      'matching playback must not be sent again'
    );
    await h.context.close();

    // Cancel while waiting, then reopen. Retrying requires explicit confirmation.
    tablet = owned('tablet', 'Tablet A', 'tablet-a');
    hang = 'unconfirmed';
    const cancel = await client('A', 1280);
    const cTarget = await openSend(cancel);
    const cCount = posts.length;
    const observed = cancel.page.waitForRequest((r) =>
      r.url().includes('/tablet/Playing')
    );
    await cTarget.click();
    await observed;
    await cancel.page.keyboard.press('Escape');
    await cancel.dialog.waitFor({ state: 'hidden' });
    const more = cancel.page.locator('button[data-name=more]').first();
    const again = cancel.page
      .locator('button[data-ui=item-action][data-name=play-on]')
      .last();
    if (!(await again.isVisible())) await more.click();
    await again.click();
    const reopened = cancel.dialog.getByRole('button', { name: /Tablet A/ });
    await reopened.click();
    await cancel.dialog
      .getByRole('group', { name: /Confirmar reenvio|Confirm resend/ })
      .waitFor();
    assert.equal(
      posts.length,
      cCount + 1,
      'reopening must not send automatically'
    );
    const send = cancel.page.waitForResponse((r) =>
      r.url().includes('/tablet/Playing')
    );
    await cancel.dialog
      .getByRole('button', { name: /^(Enviar novamente|Send again)$/ })
      .click();
    assert.equal((await send).status(), 204);
    await cancel.dialog.locator('[data-ui=remote]').waitFor();
    assert.equal(posts.length, cCount + 2);
    assert.deepEqual(cancel.errors, []);
    await cancel.context.close();

    const b = await client('B', 320);
    await b.card('Current B').waitFor();
    assert.equal(await b.page.locator('[data-ui=own-device]').count(), 1);
    await b.page
      .getByRole('button', { name: /^(Outros dispositivos|Other devices)$/ })
      .click();
    await b.dialog
      .getByText(/Nenhum outro dispositivo|No other device/)
      .waitFor();
    assert.equal(await b.dialog.locator('[data-ui=remote-device]').count(), 0);
    assert(
      await b.dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 2)
    );
    assert(
      await b.page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 2
      )
    );
    failRemoteList = true;
    await b.dialog.getByRole('alert').waitFor({ timeout: 12000 });
    assert.deepEqual(b.errors, []);
    await b.context.close();
    console.log(
      'PASS: own activity list, timeline, Unpause HTTP, revoked target, failed/retried PlayNow with position, same-context backend rollback and legacy media redaction, acknowledgement timeout and rejected resend without duplicate, close/reopen confirmation, empty/offline states, 320px containment, no uncaught errors.'
    );
  }
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
}
