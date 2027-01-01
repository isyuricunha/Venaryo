// Optional browser acceptance for catalog-episode-identities.mjs.
// Point VENARYO_QA_WEB_DIST, PLAYWRIGHT_CORE and CHROMIUM_PATH to local builds.
// The catalog response is not mocked: the real library route serves it.
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

export async function checkShelf(origin, viewId, expected) {
  const { chromium } = await import(
    pathToFileURL(process.env.PLAYWRIGHT_CORE).href
  );
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    headless: true,
    args: ['--no-sandbox', '--disable-background-networking'],
  });
  try {
    for (const width of [1280, 390]) {
      const c = await browser.newContext({
        viewport: { width, height: 900 },
        locale: 'pt-BR',
        serviceWorkers: 'block',
        reducedMotion: 'reduce',
        extraHTTPHeaders: { 'x-fixture-viewer': 'viewer-a' },
      });
      const rowRequests = [];
      try {
        await c.route('**/*', async (route) => {
          const req = route.request(),
            u = new URL(req.url()),
            path = u.pathname;
          if (u.protocol === 'data:' || u.protocol === 'blob:')
            return route.continue();
          if (u.origin !== origin) return route.abort();
          if (path === '/jellyfin/web/' || path.startsWith('/jellyfin-web/'))
            return route.continue();
          if (
            path.endsWith('/Items') &&
            u.searchParams.get('ParentId') === viewId
          ) {
            rowRequests.push(u.pathname);
            return route.continue();
          }
          const json = (body) => route.fulfill({ json: body });
          // Only bootstrap and unrelated dashboard widgets are synthetic.
          if (path.endsWith('/System/Info/Public'))
            return json({
              Id: 'QA',
              ServerName: 'Synthetic Venaryo',
              StartupWizardCompleted: true,
              aiostreams: { features: { canonicalTitles: 1 } },
            });
          if (path.endsWith('/Users/Me'))
            return json({
              Id: 'viewer-a',
              Name: 'Fixture viewer',
              ServerId: 'QA',
              Policy: { EnableMediaPlayback: true },
              Configuration: {},
            });
          if (path.endsWith('/Access')) return json({ reason: null });
          if (path.endsWith('/UserViews') || path.endsWith('/Views'))
            return json({
              Items: [
                {
                  Id: viewId,
                  Name: 'Fixture series',
                  Type: 'CollectionFolder',
                  CollectionType: 'tvshows',
                },
              ],
              TotalRecordCount: 1,
            });
          if (path.includes('/Branding/') || path.includes('/Images/'))
            return route.fulfill({
              contentType: 'image/svg+xml',
              body: '<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128"/>',
            });
          if (path.includes('/DisplayPreferences/'))
            return json({ CustomPrefs: { saved: '1' } });
          if (
            path.endsWith('/Users/Public') ||
            path.endsWith('/AIOStreams/Users')
          )
            return json([]);
          if (req.method() === 'POST') return route.fulfill({ status: 204 });
          return json({ Items: [], TotalRecordCount: 0 });
        });
        await c.addInitScript((base) => {
          localStorage.setItem(
            'jellyfin_credentials',
            JSON.stringify({
              Servers: [
                {
                  Id: 'QA',
                  ManualAddress: base + '/jellyfin',
                  UserId: 'viewer-a',
                  AccessToken: 'fixture-a',
                  DateLastAccessed: 0,
                  LastConnectionMode: 2,
                },
              ],
            })
          );
        }, origin);
        const page = await c.newPage();
        const errors = [];
        page.on('pageerror', (e) => errors.push(e.message));
        await page.routeWebSocket('**/*', () => {});
        await page.goto(
          origin + '/jellyfin/web/#/discover/' + viewId + '?kind=Series',
          { timeout: 20_000 }
        );
        const cards = page.locator('[data-ui="poster-card-title"]');
        try {
          await cards.first().waitFor({ timeout: 10_000 });
        } catch (e) {
          throw new Error(
            'No visible title on ' +
              width +
              'px: ' +
              (await page.locator('body').innerText()) +
              ' | ' +
              errors.join('; ') +
              '; grid requests: ' +
              rowRequests.length,
            { cause: e }
          );
        }
        assert.deepEqual(
          (await cards.allTextContents()).map((t) => t.trim()).sort(),
          [...expected].sort()
        );
        assert.ok(
          rowRequests.length > 0,
          'The browser must call the real listing route.'
        );
        assert.deepEqual(errors, []);
      } finally {
        await c.close();
      }
    }
  } finally {
    await browser.close();
  }
}
