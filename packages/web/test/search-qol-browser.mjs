/** Built search UI, loopback-only synthetic catalogs, no provider or media requests.
 * PLAYWRIGHT_CORE=/path/to/index.mjs CHROMIUM_PATH=/path/to/chrome node test/search-qol-browser.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync, realpathSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, extname, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const { chromium } = await import(
  pathToFileURL(process.env.PLAYWRIGHT_CORE).href
);
const dist = realpathSync(
  resolve(dirname(fileURLToPath(import.meta.url)), '../dist')
);
const mime = {
  '.html': 'text/html',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
};
const posters = [
  ['#27193d', '#e3aa73'],
  ['#15344a', '#70adc1'],
  ['#312934', '#a9849e'],
  ['#1f3b37', '#c4ae7d'],
];
const results = Array.from({ length: 26 }, (_, index) => ({
  Id: (index + 1).toString(16).padStart(32, '0'),
  Type: index % 2 ? 'Movie' : 'Series',
  Name: 'Luz de teste ' + String(index + 1).padStart(2, '0'),
  ProductionYear: 2020 + (index % 5),
  Overview: 'Synthetic search result.',
  ImageTags: { Primary: 'fixture' },
}));
let titleRequests = 0;
const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const path = url.pathname;
  const send = (body, contentType = 'application/json', status = 200) => {
    res.writeHead(status, { 'Content-Type': contentType });
    res.end(contentType === 'application/json' ? JSON.stringify(body) : body);
  };
  const list = (items = []) =>
    send({ Items: items, TotalRecordCount: items.length });
  if (path === '/jellyfin/web/' || path.startsWith('/jellyfin-web/')) {
    const file =
      path === '/jellyfin/web/'
        ? resolve(dist, 'index.html')
        : resolve(dist, path.slice('/jellyfin-web/'.length));
    if (!file.startsWith(dist + sep)) return send({}, undefined, 404);
    try {
      return send(
        readFileSync(file),
        mime[extname(file)] ?? 'application/octet-stream'
      );
    } catch {
      return send({}, undefined, 404);
    }
  }
  if (path.endsWith('/System/Info/Public'))
    return send({
      Id: 'qa-search',
      ServerName: 'Synthetic Venaryo',
      StartupWizardCompleted: true,
      aiostreams: { features: { canonicalTitles: 1 } },
    });
  if (path.endsWith('/Users/Me'))
    return send({
      Id: 'qa-viewer',
      Name: 'Fixture viewer',
      ServerId: 'qa-search',
      Policy: { EnableMediaPlayback: true },
      Configuration: {},
    });
  if (path.endsWith('/Access')) return send({ reason: null });
  if (path.endsWith('/Users/Public') || path.endsWith('/AIOStreams/Users'))
    return send([]);
  if (path.includes('/DisplayPreferences/'))
    return send({ CustomPrefs: { saved: '1' } });
  if (path.includes('/Branding/') || path.includes('/Images/')) {
    const id = path.match(/\b([a-f\d]{32})\b/iu)?.[1];
    const [background, figure] =
      posters[Number.parseInt(id?.slice(-2) ?? '0', 16) % 4];
    return send(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 300"><rect width="200" height="300" fill="' +
        background +
        '"/><circle cx="104" cy="118" r="52" fill="' +
        figure +
        '"/><path d="M-20 300 130 151l99 149z" fill="' +
        figure +
        '" opacity=".35"/></svg>',
      'image/svg+xml'
    );
  }
  if (path.endsWith('/Items') && url.searchParams.has('SearchTerm')) {
    const terms = url.searchParams.get('SearchTerm');
    const kinds = url.searchParams.get('IncludeItemTypes')?.split(',') ?? [];
    if (kinds.some((kind) => kind === 'Movie' || kind === 'Series'))
      titleRequests++;
    const rows =
      terms === 'Sem resultados'
        ? []
        : terms === 'Poucos títulos'
          ? results.slice(0, 5)
          : results;
    return list(rows.filter((item) => kinds.includes(item.Type)));
  }
  const item = results.find(({ Id }) => path.endsWith('/Items/' + Id));
  if (item) return send(item);
  if (req.method === 'POST') {
    res.writeHead(204);
    return res.end();
  }
  return list();
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH,
  headless: true,
  args: ['--no-sandbox', '--disable-background-networking'],
});
try {
  for (const [width, tv] of [
    [360, false],
    [390, false],
    [1280, false],
    [390, true],
  ]) {
    const compact = width < 640 && !tv;
    const context = await browser.newContext({
      viewport: { width, height: 844 },
      hasTouch: compact,
      isMobile: compact,
      locale: 'pt-BR',
      serviceWorkers: 'block',
      reducedMotion: 'reduce',
    });
    try {
      await context.route('**/*', (route) => {
        const url = new URL(route.request().url());
        return url.origin === origin ||
          ['blob:', 'data:'].includes(url.protocol)
          ? route.continue()
          : route.abort();
      });
      await context.addInitScript(
        ([base, tv]) => {
          localStorage.setItem(
            'jellyfin_credentials',
            JSON.stringify({
              Servers: [
                {
                  Id: 'qa-search',
                  ManualAddress: base + '/jellyfin',
                  UserId: 'qa-viewer',
                  AccessToken: 'synthetic-only',
                  DateLastAccessed: 0,
                  LastConnectionMode: 2,
                },
              ],
            })
          );
          if (tv) window.webOSSystem = { deviceInfo: '{}' };
        },
        [origin, tv]
      );
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.routeWebSocket('**/*', () => {});
      await page.goto(origin + '/jellyfin/web/#/search?q=Luz%20de%20teste');
      const search = page.locator('[data-page="search"]:not([inert])');
      const grid = search.locator('[data-ui="card-grid"]');
      const cards = grid.locator('[data-ui="poster-card"]');
      try {
        await cards.first().waitFor({ timeout: 12_000 });
      } catch (error) {
        throw new Error(
          (await page.locator('body').innerText()) + '; ' + errors.join('; '),
          { cause: error }
        );
      }
      const columns = await grid.evaluate(
        (node) => getComputedStyle(node).gridTemplateColumns.split(' ').length
      );
      const count = await cards.count();
      const more = search.locator('[data-ui="search-more"]');
      const list = search.locator('[data-ui="search-list-item"]');
      if (compact) {
        assert.equal(columns, 2);
        assert.equal(count, 8);
        assert.ok(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth + 1
          )
        );
        assert.match(
          await search.locator('[data-ui="search-range"]').innerText(),
          /1–8 de 26 títulos/u
        );
        if (process.env.VENARYO_SEARCH_SNAPSHOTS)
          await page.screenshot({
            path: resolve(
              process.env.VENARYO_SEARCH_SNAPSHOTS,
              'search-' + width + '.png'
            ),
          });
        await more.scrollIntoViewIfNeeded();
        const iconAligned = await more.evaluate((button) => {
          const icon = button.querySelector('svg').getBoundingClientRect();
          const label = document.createRange();
          label.selectNodeContents(button.lastElementChild);
          const text = label.getBoundingClientRect();
          return (
            icon.right <= text.left &&
            Math.abs(icon.y + icon.height / 2 - text.y - text.height / 2) <= 2
          );
        });
        assert.ok(iconAligned, 'show more icon and label share a row');
        const beforeY = await page.evaluate(() => scrollY);
        const beforeRequests = titleRequests;
        assert.ok(beforeY > 300);
        await more.click();
        assert.equal(await cards.count(), 16);
        assert.equal(
          titleRequests,
          beforeRequests,
          'reveal should not search again'
        );
        assert.ok(
          await page.evaluate((y) => scrollY >= y - 110, beforeY),
          'reveal reset scroll'
        );
        assert.match(
          await search.locator('[data-ui="search-range"]').textContent(),
          /1–16 de 26 títulos/u
        );
        assert.match(
          await page.evaluate(() =>
            document.activeElement?.getAttribute('href')
          ),
          /0009$/u
        );
        await cards.nth(8).click();
        await page.waitForURL(/\/item\/0+9$/u);
        await page.goBack();
        await cards.nth(15).waitFor();
        assert.equal(await cards.count(), 16);
        assert.ok(
          await page.evaluate((y) => scrollY >= y - 260, beforeY),
          'back reset scroll'
        );
        await search
          .locator('[data-ui="search-filter"][data-kind="Movie"]')
          .click();
        assert.equal(
          await cards.count(),
          8,
          'filter resets the revealed count'
        );
        await search
          .locator('[data-ui="search-view"][data-view="list"]')
          .click();
        assert.equal(await list.count(), 8);
        await more.focus();
        await more.press('Enter');
        assert.equal(await list.count(), 13);
        assert.equal(await more.count(), 0);
        assert.equal(
          await page.evaluate(() =>
            document.activeElement?.getAttribute('data-result-index')
          ),
          '8'
        );
        const input = search.locator('[data-ui="search-input"]');
        await input.fill('Poucos títulos');
        await input.press('Enter');
        await list.first().waitFor();
        assert.equal(await list.count(), 5, 'a new term keeps list view');
        assert.equal(await more.count(), 0);
        await input.fill('Sem resultados');
        await input.press('Enter');
        await search
          .getByText(/Sem resultados/u)
          .last()
          .waitFor();
        assert.equal(await list.count(), 0);
        await search.locator('[data-ui="search-clear"]').click();
        assert.equal(await input.inputValue(), '');
      } else {
        assert.equal(count, columns * 2);
        assert.equal(await more.count(), 0);
        const next = search.locator('[data-ui="search-pages"] button').last();
        assert.equal(await next.isEnabled(), true);
        const first = await cards.first().textContent();
        await next.click();
        assert.notEqual(await cards.first().textContent(), first);
      }
      assert.deepEqual(errors, []);
      console.log(
        'search QoL: ' +
          width +
          'px, ' +
          (tv ? 'webOS fixture' : 'browser') +
          ', ' +
          count +
          ' initial cards'
      );
    } finally {
      await context.close();
    }
  }
} finally {
  await browser.close();
  server.closeAllConnections();
  server.close();
}
