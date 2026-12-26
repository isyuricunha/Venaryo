// Run after building packages/web. No accounts, external requests or production data.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';
import { chromium } from '../../../demo/node_modules/playwright-core/index.mjs';

const origin = 'http://127.0.0.1:49191';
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

async function open(name, width, locale = 'en-GB') {
  const profile = {
    Id: name,
    Name: name,
    ServerId: 'server-fixture',
    Policy: { EnableMediaPlayback: true },
    Configuration: {},
  };
  rows.set(name, [
    notice('highlighted', 'Recording notice', {
      banner: true,
      severity: 'warning',
    }),
    notice('ordinary', 'Subtitle update'),
  ]);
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
  await page.addInitScript(
    (name) =>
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
      ),
    name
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
    if (p.endsWith('/System/Info/Public'))
      return json({
        Id: 'server-fixture',
        ServerName: 'Fixture',
        StartupWizardCompleted: true,
        aiostreams: { features: supported ? { notices: 1 } : {} },
      });
    if (p.endsWith('/Users/Me')) return json(profile);
    if (p.endsWith('/Access')) return json({ reason: null });
    if (p.endsWith('/AIOStreams/Users') || p.endsWith('/Users/Public'))
      return json([]);
    if (p.includes('/Venaryo/Notices')) {
      const auth = req.headers().authorization;
      authHeader.push(name);
      if (!auth?.includes('Token="mock-' + name + '"')) return json({}, 401);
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
      return json({
        items: data.slice(offset, offset + 20),
        total: data.length,
        unreadCount: data.filter((n) => !n.read).length,
        banner: data.find((n) => n.banner && !n.read) ?? null,
      });
    }
    return json({ Items: [], TotalRecordCount: 0 });
  });
  await page.goto(origin + '/jellyfin/web/#/');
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
