// After building with VENARYO_TV_BUILD=1, install the pinned test dependencies in demo/.
// Run: node packages/web/scripts/smart-tv-signin.mjs [path/to/dist-standalone]
// No real accounts, credentials, release artifacts or remote media are used.
import { chromium } from '../../../demo/node_modules/playwright-core/index.mjs';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = resolve(process.argv[2] ?? 'packages/web/dist-standalone');
if (!existsSync(join(dist, 'index.html')))
  throw new Error('Build the standalone TV payload first');
const isolated = process.env.TV_TEST_ISOLATED === '1';
if (isolated && !existsSync('/.dockerenv'))
  throw new Error(
    'Use a disposable network-isolated container for this option'
  );
const browser = await chromium.launch({
  chromiumSandbox: !isolated,
  ...(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {}),
});
try {
  for (const host of ['webos', 'tizen', 'browser']) {
    const ctx = await browser.newContext({
      viewport: { width: 1280, height: 720 },
      locale: 'pt-BR',
      serviceWorkers: 'block',
    });
    const log = [],
      errors = [],
      external = [];
    let sends = 0;
    await ctx.addInitScript((host) => {
      let exits = 0;
      if (host === 'webos')
        Object.defineProperty(window, 'webOSSystem', {
          value: {
            platformBack() {
              window.__exits = ++exits;
            },
          },
        });
      else if (host === 'tizen')
        window.tizen = {
          application: {
            getCurrentApplication: () => ({
              exit: () => {
                window.__exits = ++exits;
              },
            }),
          },
        };
      const base = 'https://fixture.invalid/jellyfin/u/tv';
      localStorage.setItem(
        'aiostreams-web-servers',
        JSON.stringify([{ base, name: 'Venaryo', logo: null, lastUsed: 123 }])
      );
      localStorage.setItem('aiostreams-web-server', JSON.stringify(base));
    }, host);
    await ctx.routeWebSocket('**/*', () => {});
    await ctx.route(/^https?:/, (route) => {
      const u = new URL(route.request().url());
      if (u.hostname !== 'fixture.invalid') {
        external.push(u.hostname);
        return route.abort();
      }
      const path = u.pathname.replace('/jellyfin/u/tv', '');
      log.push(route.request().method() + ' ' + path);
      let data = {};
      if (path === '/System/Info/Public')
        data = {
          ServerName: 'Venaryo',
          Version: '10.11.0',
          Id: 'fixture',
          aiostreams: { features: { configSignIn: 1, discordSignIn: 1 } },
        };
      else if (path === '/QuickConnect/Enabled') data = true;
      else if (path === '/Users/Public') data = [];
      else if (path === '/QuickConnect/Initiate') {
        data = { Secret: 'one-use-test', Code: '482931' };
        sends++;
      } else if (path === '/QuickConnect/Connect')
        data = { Authenticated: false, Secret: 'one-use-test', Code: '482931' };
      const headers = {
        'access-control-allow-origin': 'null',
        'access-control-allow-credentials': 'true',
        'access-control-allow-methods': 'GET, POST, OPTIONS',
        'access-control-allow-headers':
          route.request().headers()['access-control-request-headers'] || '*',
      };
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers,
        body: JSON.stringify(data),
      });
    });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push(String(e)));
    const index = pathToFileURL(join(dist, 'index.html')).href;
    try {
      await page.goto(index);
      await page.waitForSelector('[data-page=sign-in]', { timeout: 10000 });

      if (host === 'browser') {
        assert.equal(
          await page.locator('[data-ui=tv-signin-methods]').count(),
          0
        );
        assert.equal(
          await page.locator('[data-ui=discord-sign-in]').count(),
          1
        );
      } else {
        const btns = page.locator('[data-ui=tv-signin-methods] button');
        assert.equal(await btns.count(), 2);
        await page.waitForSelector('#splash', { state: 'detached' });
        if (process.env.TV_TEST_SCREENSHOTS) {
          await page.screenshot({
            path: join(process.env.TV_TEST_SCREENSHOTS, host + '-signin.png'),
          });
        }
        assert.equal(
          await btns.nth(0).evaluate((b) => b === document.activeElement),
          true
        );
        await page.keyboard.press('Enter');
        await page.waitForSelector('[data-ui=quick-connect-code]');
        assert.equal(
          (
            await page.locator('[data-ui=quick-connect-code]').textContent()
          ).trim(),
          '482931'
        );
        if (process.env.TV_TEST_SCREENSHOTS) {
          await page.screenshot({
            path: join(process.env.TV_TEST_SCREENSHOTS, host + '-pair.png'),
          });
        }
        const back = async () =>
          page.evaluate(
            (n) => {
              for (const type of ['keydown', 'keyup'])
                window.dispatchEvent(
                  new KeyboardEvent(type, {
                    key: 'Unidentified',
                    keyCode: n,
                    which: n,
                    bubbles: true,
                    cancelable: true,
                  })
                );
            },
            host === 'tizen' ? 10009 : 461
          );
        await back();
        await page.waitForSelector('[data-ui=tv-signin-methods]');
        assert.equal(
          await btns.nth(0).evaluate((b) => b === document.activeElement),
          true
        );
        await page.keyboard.press('ArrowDown');
        assert.equal(
          await btns.nth(1).evaluate((b) => b === document.activeElement),
          true
        );
        await page.keyboard.press('Enter');
        await page.waitForSelector('[data-name=sign-in] form');
        assert.equal(
          await page.locator('[data-ui=discord-sign-in]').count(),
          0
        );
        await back();
        await page.waitForSelector('[data-ui=tv-signin-methods]');
        assert.equal(
          await btns.nth(1).evaluate((b) => b === document.activeElement),
          true
        );
        assert.equal(await page.evaluate(() => window.__exits ?? 0), 0);
        assert.equal(sends, 1);
      }
      assert.deepEqual(errors, []);
      assert.deepEqual(external, []);
      console.log('PASS', host);
    } catch (e) {
      console.error(
        'FAIL',
        host,
        errors,
        log,
        external,
        await page.locator('body').innerText()
      );
      throw e;
    } finally {
      await ctx.close();
    }
  }
} finally {
  await browser.close();
}
