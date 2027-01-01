// Run after building the standalone web payload. Only local assets and
// synthetic API/bridge responses are used; this does not launch an OS app.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { extname, resolve, sep } from 'node:path';
import { chromium } from '../../../demo/node_modules/playwright-core/index.mjs';

const dist = resolve(process.argv[2] ?? 'packages/web/dist-standalone');
const app = 'https://app.fixture.invalid';
const origin = 'https://server.fixture.invalid';
const second = 'https://second.fixture.invalid';
const redirect = 'https://redirect.fixture.invalid';
const wrong = 'https://wrong.fixture.invalid';
const mount = origin + '/jellyfin/u/stream';
const otherMount = second + '/jellyfin/p/profile-fixture';
const itemId = 'a111010000000207e5ffffffff000000';
const user = {
  Id: '1'.repeat(32),
  Name: 'Fixture',
  ServerId: 'fixture',
  Policy: { EnableMediaPlayback: true },
  Configuration: {},
};
const title = {
  Id: itemId,
  Type: 'Movie',
  Name: 'Shared Film Fixture',
  Overview: 'Only synthetic metadata is provided.',
  ProductionYear: 2001,
  ServerId: user.ServerId,
  UserData: {},
};
const titleLink = (server = origin) =>
  `aiostreams://item/${itemId}?server=${encodeURIComponent(server)}&shared=1`;
const mime = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
};
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
try {
  async function scenario(name, opts, run) {
    const context = await browser.newContext({
      locale: 'en-GB',
      viewport: {
        width: opts.platform === 'android' ? 390 : 1280,
        height: 820,
      },
      serviceWorkers: 'block',
    });
    const requests = [];
    const unexpected = [];
    const errors = [];
    let rejectCached;
    let validationBlocked = !!opts.validationBlocked;
    const cachedPending = new Promise((resolve) => {
      rejectCached = resolve;
    });
    await context.addInitScript(
      ({ opts, cold, user, mount, otherMount }) => {
        const servers = [mount, ...(opts.second ? [otherMount] : [])];
        localStorage.setItem(
          'aiostreams-web-servers',
          JSON.stringify(
            servers.map((base) => ({
              base,
              name: 'Fixture Venaryo',
              logo: null,
              lastUsed: 1,
            }))
          )
        );
        localStorage.setItem('aiostreams-web-server', JSON.stringify(mount));
        if (opts.token) {
          localStorage.setItem(
            'jellyfin_credentials',
            JSON.stringify({
              Servers: servers.map((base) => ({
                Id: user.ServerId,
                ManualAddress: base,
                UserId: user.Id,
                AccessToken: opts.token,
                DateLastAccessed: 1,
                LastConnectionMode: 2,
              })),
            })
          );
          localStorage.setItem(
            'aiostreams-web-saved-user:' + mount,
            JSON.stringify(user)
          );
        }
        const listeners = new Set();
        window.testLink = (url) => {
          listeners.forEach((listen) => listen({ type: 'link', url }));
        };
        let pending = cold;
        window.aiostreamsApp = {
          protocol: 2,
          platform: opts.platform ?? 'linux',
          device: 'Fixture device',
          version: '1',
          tv: !!opts.tv,
          tvEdition: !!opts.tv,
          subscribe(listener) {
            listeners.add(listener);
            return () => listeners.delete(listener);
          },
          send(message) {
            if (message.type === 'links-ready' && pending) {
              const url = pending;
              pending = null;
              queueMicrotask(() => window.testLink(url));
            }
          },
        };
      },
      { opts, cold: opts.cold ? titleLink() : null, user, mount, otherMount }
    );
    await context.routeWebSocket('**/*', (socket) => socket.close());
    await context.route(/^https?:/, async (route) => {
      const url = new URL(route.request().url());
      if (url.origin === app) {
        const path = resolve(
          dist,
          url.pathname === '/' ? './index.html' : '.' + url.pathname
        );
        if (!path.startsWith(dist + sep) || !existsSync(path))
          return route.fulfill({ status: 404 });
        return route.fulfill({
          body: readFileSync(path),
          contentType: mime[extname(path)] ?? 'application/octet-stream',
        });
      }
      if (![origin, second, redirect, wrong].includes(url.origin)) {
        unexpected.push(url.origin);
        return route.abort();
      }
      const method = route.request().method();
      const forTitle =
        url.pathname.endsWith('/Items') &&
        (url.searchParams.get('Ids') ?? url.searchParams.get('ids')) === itemId;
      const request = {
        method,
        origin: url.origin,
        path: url.pathname,
        forTitle,
      };
      requests.push(request);
      const headers = {
        'access-control-allow-origin': app,
        'access-control-allow-credentials': 'true',
        'access-control-allow-methods': 'GET, POST, OPTIONS',
        'access-control-allow-headers':
          route.request().headers()['access-control-request-headers'] ?? '*',
      };
      if (method === 'OPTIONS') return route.fulfill({ status: 204, headers });
      const path = url.pathname.replace(/^\/jellyfin(?:\/(?:u|p)\/[^/]+)?/, '');
      if (
        url.origin === redirect &&
        path === '/System/Info/Public' &&
        opts.slow
      ) {
        await cachedPending;
      } else if (url.origin === redirect && path === '/System/Info/Public') {
        return route.fulfill({
          status: 302,
          headers: {
            ...headers,
            location: wrong + '/jellyfin/System/Info/Public',
          },
        });
      }
      let body = {};
      let status = 200;
      if (path === '/System/Info/Public') {
        body = {
          Id: user.ServerId,
          ServerName: 'Fixture Venaryo',
          Version: '10.11.0',
          aiostreams: { features: { linkedSignIn: opts.linked ? 1 : 0 } },
        };
      } else if (path === '/Users/Me') {
        const validations = requests.filter((r) =>
          r.path.endsWith('/Users/Me')
        ).length;
        if (opts.denied) {
          status = 403;
          body = { Message: 'Permission denied' };
        } else if (
          validationBlocked ||
          (opts.validationFailures && validations <= opts.validationFailures)
        ) {
          status = 503;
          body = { Message: 'Temporary fixture failure' };
        } else if (
          opts.token === 'expired' &&
          (route.request().headers().authorization?.includes('expired') ||
            route.request().headers()['x-emby-token'] === 'expired')
        ) {
          await cachedPending;
          status = 401;
          body = { Message: 'Unauthorized' };
        } else body = user;
      } else if (path === '/Users/AuthenticateByName') {
        if (opts.linked && url.pathname.includes('/u/stream/')) {
          status = 401;
          body = { Message: 'Invalid username or password' };
        } else {
          body = {
            User: user,
            AccessToken: 'authorised',
            ServerId: user.ServerId,
          };
        }
      } else if (path === '/Users/Public') {
        body = [];
      } else if (path === '/QuickConnect/Enabled') {
        body = false;
      } else if (forTitle) {
        body = { Items: [title], TotalRecordCount: 1, StartIndex: 0 };
      } else if (/\/(?:Items|Views|Latest|Similar|Resume|NextUp)$/.test(path)) {
        body = { Items: [], TotalRecordCount: 0, StartIndex: 0 };
      }
      request.status = status;
      await route.fulfill({ status, headers, json: body });
    });
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    page.on('pageerror', (error) => errors.push(error.message));
    try {
      await page.goto(app);
      await page.waitForFunction(() => typeof window.testLink === 'function');
      await run(page, requests, rejectCached, () => {
        validationBlocked = false;
      });
      assert.deepEqual(unexpected, [], name + ': external traffic');
      assert.deepEqual(errors, [], name + ': page errors');
      console.log('PASS', name);
    } catch (error) {
      console.error(name, page.url(), requests.slice(-15), errors);
      console.error((await page.locator('body').innerText()).slice(0, 700));
      throw error;
    } finally {
      rejectCached();
      await context.close();
    }
  }

  const signIn = async (page) => {
    const form = page.locator('[data-ui=auth-card]');
    await form.locator('input[autocomplete=username]').fill('Fixture');
    await form.locator('input[type=password]').fill('fixture-only');
    await form.getByRole('button', { name: 'Sign in', exact: true }).click();
  };
  const expectTitle = async (page) => {
    await page.waitForURL('**/#/item/' + itemId);
    await page
      .getByRole('heading', { name: title.Name, exact: true })
      .waitFor();
  };
  const current = (page) =>
    page.evaluate(() =>
      JSON.parse(localStorage.getItem('aiostreams-web-server'))
    );
  const emit = (page, server) =>
    page.evaluate((url) => window.testLink(url), titleLink(server));

  await scenario(
    'Android cold link waits for sign-in on its existing alias',
    {
      platform: 'android',
      cold: true,
    },
    async (page, calls) => {
      await page.locator('[data-page=sign-in]').waitFor();
      assert.equal(
        calls.some((r) => r.forTitle),
        false
      );
      await signIn(page);
      await expectTitle(page);
      assert.equal(await current(page), mount);
      assert.equal(
        calls.some(
          (r) => r.path === '/jellyfin/u/stream/Users/AuthenticateByName'
        ),
        true
      );
    }
  );

  await scenario(
    'expired boot token cannot consume a native title before reauth',
    {
      cold: true,
      token: 'expired',
    },
    async (page, calls, reject) => {
      await page.waitForFunction(() =>
        document.body.classList.contains('jellyfin-web')
      );
      assert.equal(page.url().includes(itemId), false);
      assert.equal(
        calls.some((r) => r.forTitle),
        false
      );
      reject();
      await page.locator('[data-page=sign-in]').waitFor();
      await signIn(page);
      await expectTitle(page);
    }
  );

  await scenario(
    'linked sign-in changing to the same-origin public mount keeps the target',
    {
      cold: true,
      linked: true,
    },
    async (page) => {
      await signIn(page);
      await expectTitle(page);
      assert.equal(await current(page), origin + '/jellyfin');
    }
  );

  for (const platform of ['windows', 'macos', 'linux']) {
    await scenario(
      platform + ' opens a warm title without selecting another server',
      {
        platform,
        token: 'authorised',
      },
      async (page) => {
        await page.locator('[data-page=home]').waitFor();
        await emit(page);
        await expectTitle(page);
        assert.equal(await current(page), mount);
      }
    );
  }

  await scenario(
    'foreign saved origin opens only after consent; cancel is inert',
    {
      token: 'authorised',
      second: true,
    },
    async (page, calls) => {
      await page.locator('[data-page=home]').waitFor();
      await emit(page, second);
      const dialog = page.getByRole('dialog', { name: 'Open a shared title' });
      await dialog.getByRole('button', { name: 'Cancel' }).click();
      assert.equal(await current(page), mount);
      assert.equal(
        calls.some((r) => r.origin === second),
        false
      );
      await emit(page, second);
      await dialog.getByRole('button', { name: 'Continue' }).click();
      await expectTitle(page);
      assert.equal(await current(page), otherMount);
      assert.equal(
        calls.some((r) => r.origin === origin && r.forTitle),
        false
      );
    }
  );

  await scenario(
    'confirmed add does not follow a redirect to another origin',
    {
      token: 'authorised',
    },
    async (page, calls) => {
      await page.locator('[data-page=home]').waitFor();
      await emit(page, redirect);
      await page
        .getByRole('dialog', { name: 'Open a shared title' })
        .getByRole('button', { name: 'Continue' })
        .click();
      const form = page.locator('[data-ui=auth-card]');
      await form.getByRole('button', { name: 'Connect' }).click();
      await form.getByText('No server answered at that address.').waitFor();
      assert.equal(await current(page), null);
      assert.equal(
        calls.some((r) => r.origin === wrong),
        false
      );
    }
  );

  const confirm = (page) =>
    page
      .getByRole('dialog', { name: 'Open a shared title' })
      .getByRole('button', { name: 'Continue' })
      .click();
  const startSlowAdd = async (page) => {
    await page.locator('[data-page=home]').waitFor();
    await emit(page, redirect);
    await confirm(page);
    const form = page.locator('[data-ui=auth-card]');
    const pending = page.waitForRequest(
      redirect + '/jellyfin/System/Info/Public'
    );
    await form.getByRole('button', { name: 'Connect' }).click();
    await pending;
    return form;
  };

  await scenario(
    'latest confirmed share cannot be replaced by an old in-flight connection',
    { token: 'authorised', second: true, slow: true },
    async (page, calls, release) => {
      await startSlowAdd(page);
      await emit(page, second);
      await confirm(page);
      await expectTitle(page);
      assert.equal(await current(page), otherMount);
      release();
      await new Promise((done) => setTimeout(done, 700));
      assert.equal(await current(page), otherMount);
      assert.equal(
        await page
          .getByRole('heading', { name: title.Name, exact: true })
          .count(),
        1
      );
    }
  );

  await scenario(
    'Back abandons an in-flight server add before its screen exits',
    { token: 'authorised', slow: true },
    async (page, calls, release) => {
      const form = await startSlowAdd(page);
      await form.getByText('Back', { exact: true }).click();
      release();
      await new Promise((done) => setTimeout(done, 700));
      assert.equal(await current(page), null);
      assert.equal(
        calls.some((r) => r.forTitle),
        false
      );
      assert.equal(await form.count(), 0);
    }
  );

  await scenario(
    'editing an in-flight address cancels it and permits a fresh manual connection',
    { token: 'authorised', slow: true },
    async (page, calls, release) => {
      const form = await startSlowAdd(page);
      await form.locator('input[autocomplete=url]').fill(second + '/jellyfin');
      await form.getByRole('button', { name: 'Connect' }).click();
      await page.locator('[data-page=sign-in]').waitFor();
      await page.waitForFunction(
        ({ second }) =>
          JSON.parse(localStorage.getItem('aiostreams-web-server')) ===
          second + '/jellyfin',
        { second }
      );
      release();
      await new Promise((done) => setTimeout(done, 700));
      assert.equal(await current(page), second + '/jellyfin');
      assert.equal(
        calls.some((r) => r.forTitle),
        false
      );
    }
  );

  await scenario(
    'cold pending share survives one temporary cached-session validation failure',
    { token: 'authorised', cold: true, validationFailures: 1 },
    async (page, calls) => {
      await expectTitle(page);
      const validations = calls.filter((r) => r.path.endsWith('/Users/Me'));
      // The normal playback-preference query may also ask for /Users/Me.
      // The browser must actually navigate after a fresh successful check.
      assert.equal(validations[0].status, 503);
      const titleRequest = calls.findIndex((r) => r.forTitle);
      assert.ok(titleRequest >= 0);
      assert.ok(
        validations.some(
          (r) => r.status === 200 && calls.indexOf(r) < titleRequest
        )
      );
    }
  );

  await scenario(
    'exhausted cached-session checks show retry without losing the shared title',
    { token: 'authorised', cold: true, validationBlocked: true },
    async (page, calls, _release, allowValidation) => {
      const form = page.locator('[data-name=unreachable]');
      await form.getByText('Could not verify your sign-in').waitFor();
      const before = calls.filter((r) => r.path.endsWith('/Users/Me'));
      assert.ok(before.length >= 3 && before.length <= 5);
      assert.ok(before.every((r) => r.status === 503));
      assert.equal(
        calls.some((r) => r.forTitle),
        false
      );
      // The automatic restore attempt is over, not an infinite retry loop.
      await new Promise((done) => setTimeout(done, 1300));
      assert.equal(
        calls.filter((r) => r.path.endsWith('/Users/Me')).length,
        before.length
      );
      allowValidation();
      await form.getByRole('button', { name: 'Try again' }).click();
      await expectTitle(page);
      assert.ok(
        calls
          .slice(calls.indexOf(before.at(-1)) + 1)
          .some((r) => r.path.endsWith('/Users/Me') && r.status === 200)
      );
    }
  );

  await scenario(
    'permission denial never opens a shared title; Back preserves cached Home',
    { token: 'authorised', cold: true, denied: true },
    async (page, calls) => {
      const form = page.locator('[data-name=unreachable]');
      await form.getByText('Could not verify your sign-in').waitFor();
      assert.ok(calls.filter((r) => r.path.endsWith('/Users/Me')).length <= 2);
      assert.equal(
        calls.some((r) => r.forTitle),
        false
      );
      await form.getByText('Back', { exact: true }).click();
      await page.locator('[data-page=home]').waitFor();
      assert.equal(
        calls.some((r) => r.forTitle),
        false
      );
    }
  );

  await scenario(
    'Android TV ignores a native public-title handoff',
    {
      platform: 'android',
      token: 'authorised',
      cold: true,
      tv: true,
    },
    async (page, calls) => {
      await page.locator('[data-page=home]').waitFor();
      assert.equal(page.url().includes(itemId), false);
      assert.equal(
        calls.some((r) => r.forTitle),
        false
      );
    }
  );
} finally {
  await browser.close();
}
