// Run after building packages/web. No accounts, external requests or production data.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';
import { chromium } from '../../../demo/node_modules/playwright-core/index.mjs';

const dist = resolve(process.env.WEB_DIST ?? 'packages/web/dist');
const mime = {
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
};
const isolated = process.argv.includes('--isolated-container');
if (isolated && !existsSync('/.dockerenv'))
  throw new Error('Use a disposable network-isolated container for this flag');
const browser = await chromium.launch({ chromiumSandbox: !isolated });
const passed = [];
const rows = new Map();
const mistakes = [];
const authHeader = [];
const readCalls = [];
const listCalls = [];
const serverNow = new Map();
const disconnected = new Set();
const offlineNoticeCalls = [];
let supported = true;
let failure = false;
let conflict = false;
const notice = (id, title, extra = {}) => ({
  id,
  revision: 1,
  title,
  body: 'Words for a profile. ' + 'longword'.repeat(36),
  severity: 'info',
  target: null,
  banner: false,
  startsAt: null,
  expiresAt: null,
  publishedAt: Date.now(),
  read: false,
  ...extra,
});

async function open(name, width, locale = 'en-GB', options = {}) {
  const origin = options.native
    ? 'https://fixture.invalid'
    : 'http://127.0.0.1:49191';
  const profile = {
    Id: name,
    Name: name,
    ServerId: 'server-fixture',
    Policy: { EnableMediaPlayback: true },
    Configuration: {},
  };
  rows.set(
    name,
    options.rows ?? [
      notice('highlighted', 'Recording notice', {
        banner: true,
        severity: 'warning',
      }),
      notice('ordinary', 'Subtitle update'),
    ]
  );
  const ctx = await browser.newContext({
    viewport: { width, height: 820 },
    locale,
    isMobile: width < 700,
    hasTouch: width < 700,
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(12_000);
  page.on('pageerror', (err) => mistakes.push(err.message));
  await page.routeWebSocket('**/socket*', () => {});
  if (options.time != null) {
    serverNow.set(name, options.time);
    await page.clock.install({ time: options.time });
  }
  if (options.native)
    await page.addInitScript(({ platform, enabled, denied }) => {
      const listeners = new Set();
      window.noticeActions = [];
      window.aiostreamsApp = {
        protocol: 2,
        deviceNotices: true,
        platform,
        device: 'Fixture',
        version: '1',
        subscribe(fn) {
          listeners.add(fn);
          return () => listeners.delete(fn);
        },
        send(m) {
          if (m.type !== 'device-notices') return;
          window.noticeActions.push(m.action);
          if (m.action === 'sync') return;
          if (m.action === 'on') enabled = !!m.grant && !denied;
          if (m.action === 'off') enabled = false;
          queueMicrotask(() =>
            listeners.forEach((fn) =>
              fn({ type: 'device-notice-state', enabled: !!enabled })
            )
          );
        },
      };
    }, options.native);
  await page.addInitScript(
    ({ name, iconOnly }) => {
      if (iconOnly)
        localStorage.setItem('aiostreams-web-interface-tab-names', 'hidden');
      localStorage.setItem(
        'jellyfin_credentials',
        JSON.stringify({
          Servers: [
            {
              Id: 'server-fixture',
              ManualAddress: location.origin + '/jellyfin',
              UserId: name,
              AccessToken: 'mock-' + name,
              DateLastAccessed: 0,
              LastConnectionMode: 2,
            },
          ],
        })
      );
    },
    { name, iconOnly: options.iconOnly }
  );
  await ctx.route('**/*', async (route) => {
    const req = route.request(),
      url = new URL(req.url()),
      p = url.pathname;
    if (url.origin !== origin) return route.abort('blockedbyclient');
    if (p === '/jellyfin/web/' || p === '/jellyfin/web')
      return route.fulfill({
        contentType: 'text/html',
        body: readFileSync(join(dist, 'index.html')),
      });
    if (p.startsWith('/jellyfin-web/')) {
      const file = resolve(dist, '.' + p.slice('/jellyfin-web'.length));
      if (!file.startsWith(dist + sep) || !existsSync(file))
        return route.fulfill({ status: 404, body: '' });
      return route.fulfill({
        contentType: mime[extname(file)] || 'application/octet-stream',
        body: readFileSync(file),
      });
    }
    const json = (data, status = 200) =>
      route.fulfill({
        status,
        contentType: 'application/json',
        headers: { 'cache-control': 'no-store' },
        body: JSON.stringify(data),
      });
    // Intercepted responses can reach Chromium even when its network
    // emulator is offline. Model the unreachable server independently.
    if (disconnected.has(name)) {
      if (p.includes('/Venaryo/Notices')) offlineNoticeCalls.push(name);
      return route.abort('internetdisconnected');
    }
    if (p.endsWith('/System/Info/Public'))
      return json({
        Id: 'server-fixture',
        ServerName: 'Fixture',
        StartupWizardCompleted: true,
        aiostreams: {
          features: supported
            ? { notices: 1, deviceNotices: 1, discovery: 1 }
            : {},
        },
      });
    if (p.endsWith('/Users/Me')) return json(profile);
    if (p.endsWith('/Access')) return json({ reason: null });
    if (p.endsWith('/AIOStreams/Users') || p.endsWith('/Users/Public'))
      return json([]);
    if (p.includes('/Venaryo/Notices')) {
      const auth = req.headers().authorization;
      authHeader.push(name);
      if (!auth?.includes('Token="mock-' + name + '"')) return json({}, 401);
      if (p.endsWith('/Device') && req.method() === 'POST')
        return json({ grant: 'test' });
      if (p.endsWith('/Discovery')) {
        await options.preferencesReady;
        return json({ items: [], language: '', resolution: '' });
      }
      if (p.endsWith('/Suggestions'))
        return json({ history: [], trending: [] });
      if (failure) return json({ Message: 'fixture error' }, 503);
      const data = rows.get(name);
      if (req.method() === 'POST') {
        if (p.endsWith('/read-all')) for (const n of data) n.read = true;
        else {
          const id = p.split('/').at(-2),
            row = data.find((n) => n.id === id);
          const revision = req.postDataJSON().revision;
          readCalls.push([name, id, revision]);
          if (conflict) {
            row.revision++;
            row.title = 'Edited recording notice';
            conflict = false;
            return json({}, 409);
          }
          if (!row || row.revision !== revision) return json({}, 409);
          row.read = true;
        }
        return json({ ok: true });
      }
      const offset = Number(url.searchParams.get('offset') || 0);
      listCalls.push([name, offset]);
      const now = serverNow.get(name) ?? Date.now();
      const active = data.filter(
        (n) =>
          (n.startsAt == null || n.startsAt <= now) &&
          (n.expiresAt == null || n.expiresAt > now)
      );
      const deadline = data
        .filter((n) => !n.read)
        .flatMap((n) => [n.startsAt, n.expiresAt])
        .filter((edge) => edge != null && edge > now);
      return json({
        ...(options.episodes
          ? { episodes: options.episodes.filter((e) => e.expiresAt > now) }
          : {}),
        items: active.slice(offset, offset + 20),
        total: active.length,
        unreadCount: active.filter((n) => !n.read).length,
        countValidUntil: deadline.length ? Math.min(...deadline) : null,
        banner: active.find((n) => n.banner && !n.read) ?? null,
      });
    }
    return json({ Items: [], TotalRecordCount: 0 });
  });
  await page.goto(origin + '/jellyfin/web/#' + (options.route ?? '/'));
  return { ctx, page };
}

async function fits(page) {
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth + 1
    ),
    true
  );
}

try {
  // A native notification can land directly in the episode inbox before the
  // separate preferences request resolves. Its focus and content must not wait.
  const epTime = Date.parse('2026-12-26T12:00:00Z');
  const epEnd = epTime + 20000;
  let allowPreferences;
  const preferencesReady = new Promise((resolve) => {
    allowPreferences = resolve;
  });
  const specific = await open('episode-focus-expiry', 320, 'pt-BR', {
    route: '/notices?notice=episode-123',
    rows: [],
    episodes: [
      {
        id: 'episode-123',
        title: 'Episódio ' + 'NomeSemEspaço'.repeat(30),
        body: 'Descrição' + 'L'.repeat(220),
        item: 'series-1',
        episode: 'episode-1',
        expiresAt: epEnd,
      },
    ],
    time: epTime,
    preferencesReady,
  });
  const ep = specific.page;
  try {
    const card = ep.locator('[data-notice-id=episode-123]');
    await card.waitFor();
    await ep.waitForFunction(
      () => document.activeElement?.dataset.noticeId === 'episode-123'
    );
    assert.ok(
      await card.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      'episode text must wrap inside its card at 320px'
    );
    await fits(ep);
  } finally {
    allowPreferences();
  }
  const episodeBell = ep.locator('[data-ui=mobile-nav] [data-name=notices]');
  await ep.locator('[data-ui=notice-unread-count]').waitFor();
  disconnected.add('episode-focus-expiry');
  await specific.ctx.setOffline(true);
  await ep.evaluate(() => window.dispatchEvent(new Event('offline')));
  await ep.waitForFunction(
    () =>
      document.querySelector('[data-action=mark-all-notices-read]')?.disabled
  );
  assert.ok(
    await ep
      .locator('[data-notice-id=episode-123]')
      .getByRole('button', { name: 'Marcar como lido' })
      .isDisabled(),
    'do not queue an episode read while offline'
  );
  const seenBefore = listCalls.filter(
    ([who]) => who === 'episode-focus-expiry'
  ).length;
  serverNow.set('episode-focus-expiry', epEnd + 1);
  await ep.clock.fastForward(epEnd + 1 - (await ep.evaluate(() => Date.now())));
  await ep
    .locator('[data-notice-id=episode-123]')
    .waitFor({ state: 'detached' });
  await ep
    .locator('[data-ui=notice-unread-count]')
    .waitFor({ state: 'detached' });
  assert.ok(
    !/\(1\)/u.test((await episodeBell.getAttribute('aria-label')) ?? '')
  );
  assert.equal(
    listCalls.filter(([who]) => who === 'episode-focus-expiry').length,
    seenBefore
  );
  disconnected.delete('episode-focus-expiry');
  await specific.ctx.setOffline(false);
  await ep.evaluate(() => window.dispatchEvent(new Event('online')));
  await ep.getByText('Nenhum aviso por enquanto.', { exact: true }).waitFor();
  await specific.ctx.close();
  passed.push(
    'native episode deep link with delayed preferences; 320px PT-BR long title; offline expiry and unread count without a fetch'
  );

  const { ctx, page } = await open('first', 1366);
  await page.locator('[data-ui="notice-banner"]').waitFor();
  assert.equal(
    await page
      .locator('[data-ui="notice-banner"]')
      .getByText('Recording notice')
      .count(),
    1
  );
  await page.locator('[data-ui="notice-banner"] button').focus();
  await page.keyboard.press('Enter');
  await page.locator('[data-ui="notice-inbox"]').waitFor();
  await page.locator('[data-notice-id=ordinary]').waitFor();
  await fits(page);
  passed.push('desktop keyboard navigation from actual Home to the inbox');
  conflict = true;
  await page
    .locator('[data-notice-id=highlighted] [data-action=mark-notice-read]')
    .click();
  await page.getByText('Edited recording notice', { exact: true }).waitFor();
  assert.equal(rows.get('first')[0].read, false);
  await page
    .locator('[data-notice-id=highlighted] [data-action=mark-notice-read]')
    .click();
  await page.waitForFunction(
    () =>
      !document.querySelector(
        '[data-notice-id=highlighted] [data-action=mark-notice-read]'
      )
  );
  assert.deepEqual(readCalls, [
    ['first', 'highlighted', 1],
    ['first', 'highlighted', 2],
  ]);
  await page.locator('[data-action=mark-all-notices-read]').click();
  await page.waitForFunction(
    () => !document.querySelector('[data-action=mark-notice-read]')
  );
  assert.equal(
    rows.get('first').every((n) => n.read),
    true
  );
  await page.goBack();
  await page.waitForURL('**/#/');
  assert.equal(
    await page.locator('[data-ui=notice-banner]:visible').count(),
    0
  );
  passed.push(
    'stale revision rejected; explicit individual/all read removes highlight but retains messages'
  );
  await ctx.close();

  const other = await open('second', 320, 'pt-BR');
  const m = other.page;
  await m.locator('[data-ui=notice-banner]').waitFor();
  await fits(m);
  const b = m.locator('[data-ui=mobile-nav] [data-name=notices]');
  await b.waitFor();
  await b.click();
  await m.getByRole('heading', { name: 'Avisos', exact: true }).waitFor();
  await m
    .locator('[data-notice-id=highlighted] [data-action=mark-notice-read]')
    .waitFor();
  await fits(m);
  passed.push(
    '320px touch/PT-BR: direct bell, long text wraps; second profile still unread'
  );
  await other.ctx.close();

  failure = true;
  const failed = await open('failure', 390);
  await failed.page.locator('[data-ui=mobile-nav] [data-name=notices]').click();
  await failed.page
    .getByText('Could not refresh notices.', { exact: true })
    .waitFor();
  failure = false;
  await failed.page.getByRole('button', { name: 'Try again' }).click();
  await failed.page.locator('[data-notice-id=ordinary]').waitFor();
  passed.push(
    '390px: failed request and explicit retry through the actual screen'
  );
  await failed.ctx.close();

  // The changing notices are on later pages (or not visible yet). The
  // page-one count cannot be corrected by subtracting its own expired rows.
  const baseTime = Date.parse('2026-12-26T12:00:00Z');
  const expiry = baseTime + 20_000;
  const start = baseTime + 40_000;
  const fixedRows = [
    ...Array.from({ length: 20 }, (_, i) =>
      notice('read-' + i, 'Already read ' + i, { read: true })
    ),
    notice('later-expiring', 'Later page expires', { expiresAt: expiry }),
    notice('later-scheduled', 'New announcement', { startsAt: start }),
  ];
  const onlineExpiry = await open('boundary-online', 320, 'en-GB', {
    rows: fixedRows.map((row) => ({ ...row })),
    time: baseTime,
    iconOnly: true,
  });
  const e = onlineExpiry.page;
  const eBell = e.locator('[data-ui=mobile-nav] [data-name=notices]');
  await eBell
    .and(e.getByRole('button', { name: 'Notices (1)', exact: true }))
    .waitFor();
  await fits(e);
  await eBell.focus();
  await e.keyboard.press('Enter');
  await e
    .locator('[data-ui=notice-unread-count]')
    .getByText('Unread: 1')
    .waitFor();
  assert.equal(await e.locator('[data-notice-id=later-expiring]').count(), 0);
  const beforeBoundary = listCalls.filter(
    ([who]) => who === 'boundary-online'
  ).length;
  serverNow.set('boundary-online', expiry + 1);
  await e.clock.fastForward(expiry + 1 - (await e.evaluate(() => Date.now())));
  await e.waitForFunction(
    () => !document.querySelector('[data-ui=notice-unread-count]')
  );
  await eBell
    .and(e.getByRole('button', { name: 'Notices', exact: true }))
    .waitFor();
  await e.waitForFunction(
    () => !document.querySelector('[data-action=mark-all-notices-read]')
  );
  for (
    let i = 0;
    i < 40 &&
    listCalls.filter(([who]) => who === 'boundary-online').length ===
      beforeBoundary;
    i++
  )
    await new Promise((resolve) => setTimeout(resolve, 50));
  const afterBoundary = listCalls.filter(
    ([who]) => who === 'boundary-online'
  ).length;
  assert.equal(
    afterBoundary,
    beforeBoundary + 1,
    'one request for shared page-zero observers'
  );
  await e.clock.fastForward(500);
  assert.equal(
    listCalls.filter(([who]) => who === 'boundary-online').length,
    afterBoundary
  );
  serverNow.set('boundary-online', start + 1);
  await e.clock.fastForward(start + 1 - (await e.evaluate(() => Date.now())));
  await eBell
    .and(e.getByRole('button', { name: 'Notices (1)', exact: true }))
    .waitFor();
  await e
    .locator('[data-ui=notice-unread-count]')
    .getByText('Unread: 1')
    .waitFor();
  await e.getByRole('button', { name: 'Next', exact: true }).click();
  await e.locator('[data-notice-id=later-scheduled]').waitFor();
  assert.equal(await e.locator('[data-notice-id=later-expiring]').count(), 0);
  await e.getByRole('button', { name: 'Account', exact: true }).click();
  await e.locator('[data-ui=account-menu]').waitFor();
  assert.equal(
    await e
      .locator('[data-ui=account-menu] [data-name=notices]:visible')
      .count(),
    0
  );
  assert.equal(
    await e.locator('[data-ui=mobile-nav] [aria-current=page]').count(),
    1
  );
  passed.push(
    'global expiry and scheduled start outside the loaded page refresh once online; keyboard/icon-only bar has one active notice entry'
  );
  await onlineExpiry.ctx.close();

  const offlineExpiry = await open('boundary-offline', 390, 'en-GB', {
    rows: fixedRows.slice(0, -1).map((row) => ({ ...row })),
    time: baseTime,
  });
  const o = offlineExpiry.page;
  const oBell = o.locator('[data-ui=mobile-nav] [data-name=notices]');
  await oBell
    .and(o.getByRole('button', { name: 'Notices (1)', exact: true }))
    .waitFor();
  await oBell.click();
  await o
    .locator('[data-ui=notice-unread-count]')
    .getByText('Unread: 1')
    .waitFor();
  await o.getByRole('button', { name: 'Next', exact: true }).click();
  await o.locator('[data-notice-id=later-expiring]').waitFor();
  // Browser's native offline signal drives the app's TanStack online manager.
  disconnected.add('boundary-offline');
  await offlineExpiry.ctx.setOffline(true);
  // On intercepted fixture origins Chromium may not send the network
  // events consistently; deliver the platform signal explicitly as well.
  await o.evaluate(() => window.dispatchEvent(new Event('offline')));
  await o
    .getByText("You're offline. Notices will refresh when you reconnect.", {
      exact: true,
    })
    .waitFor();
  const beforeOfflineEdge = listCalls.filter(
    ([who]) => who === 'boundary-offline'
  ).length;
  serverNow.set('boundary-offline', expiry + 1);
  await o.clock.fastForward(expiry + 1 - (await o.evaluate(() => Date.now())));
  await o
    .locator('[data-notice-id=later-expiring]')
    .waitFor({ state: 'detached' });
  await oBell
    .and(o.getByRole('button', { name: 'Notices', exact: true }))
    .waitFor();
  assert.equal(await o.locator('[data-ui=notice-unread-count]').count(), 0);
  assert.equal(
    await o.locator('[data-action=mark-all-notices-read]').count(),
    0
  );
  assert.equal(
    listCalls.filter(([who]) => who === 'boundary-offline').length,
    beforeOfflineEdge
  );
  assert.equal(offlineNoticeCalls.includes('boundary-offline'), false);
  disconnected.delete('boundary-offline');
  await offlineExpiry.ctx.setOffline(false);
  await o.evaluate(() => window.dispatchEvent(new Event('online')));
  await o
    .getByText("You're offline. Notices will refresh when you reconnect.", {
      exact: true,
    })
    .waitFor({ state: 'detached' });
  await o.locator('[data-notice-id=read-0]').waitFor();
  assert.equal(await o.locator('[data-ui=notice-unread-count]').count(), 0);
  assert.equal(
    await o.locator('[data-action=mark-all-notices-read]').count(),
    0
  );
  assert.ok(
    listCalls.filter(([who]) => who === 'boundary-offline').length >
      beforeOfflineEdge
  );
  passed.push(
    'paged offline expiry hides stale badge, count, expired row and bulk action; reconnect repairs pagination'
  );
  await offlineExpiry.ctx.close();

  for (const [platform, enabled, denied] of [
    ['android', false, false],
    ['windows', false, false],
    ['android', true, false],
    ['android', false, true],
  ]) {
    const { ctx, page } = await open(
      platform,
      platform === 'android' ? 390 : 1366,
      'pt-BR',
      { native: { platform, enabled, denied } }
    );
    const prompt = page.locator('[data-name="notification-invite"]');
    await page.waitForFunction(() => window.noticeActions.includes('status'));
    if (!enabled) {
      await prompt.waitFor();
      await fits(page);
      assert.equal(
        await page.evaluate(() => window.noticeActions.includes('on')),
        false
      );
      if (platform === 'windows') {
        await prompt.getByText('Agora não').click();
        assert.equal(
          await page.evaluate(() => window.noticeActions.includes('on')),
          false
        );
      } else {
        await prompt.getByText('Ativar notificações').click();
        await page.waitForFunction(() => window.noticeActions.includes('on'));
        if (denied) await prompt.getByRole('alert').waitFor();
      }
    }
    if (!denied) await prompt.waitFor({ state: 'detached' });
    await page.reload();
    await page.waitForFunction(() => window.noticeActions.includes('sync'));
    await page.waitForTimeout(300);
    assert.equal(await prompt.count(), 0);
    assert.equal(
      await page.evaluate(() => window.noticeActions.includes('on')),
      false
    );
    await ctx.close();
  }
  passed.push(
    'restored native sessions, opt-in, dismissal, existing permission and denial after reload'
  );
  supported = false;
  const old = await open('old', 390);
  await old.page.locator('[data-ui=mobile-nav]').waitFor();
  assert.equal(await old.page.locator('[data-name=notices]').count(), 0);
  await old.page.evaluate(() => {
    location.hash = '/notices';
  });
  await old.page
    .getByText('This server does not offer notices.', { exact: true })
    .waitFor();
  assert.equal(authHeader.includes('old'), false);
  passed.push(
    'older servers: no bell or unsupported API traffic, even via direct route'
  );
  await old.ctx.close();
  assert.deepEqual(mistakes, []);
  console.log(
    JSON.stringify(
      { browser: browser.version(), passed, uncaught: mistakes.length },
      null,
      2
    )
  );
} finally {
  await browser.close();
}
