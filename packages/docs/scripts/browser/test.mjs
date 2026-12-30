import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, readFile, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { resolve, extname, sep } from 'node:path';
import { chromium } from 'playwright-core';

const root = resolve(process.argv[2]);
const mount = '/Venaryo/';
const docs = mount + 'docs/';
const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain',
  '.mdx': 'text/plain',
  '.xml': 'application/xml',
};
// Serve exactly what Pages serves; no SPA fallback or rewrites that can mask 404s.
const server = createServer(async (req, res) => {
  try {
    const pathname = decodeURIComponent(
      new URL(req.url, 'http://localhost').pathname
    );
    if (!pathname.startsWith(mount)) {
      res.writeHead(404).end();
      return;
    }
    let file = resolve(root, '.' + pathname.slice(mount.length - 1));
    if (file !== root && !file.startsWith(root + sep)) {
      res.writeHead(404).end();
      return;
    }
    if ((await stat(file)).isDirectory()) {
      if (!pathname.endsWith('/')) {
        res.writeHead(301, { location: pathname + '/' }).end();
        return;
      }
      file = resolve(file, 'index.html');
    }
    const data = await readFile(file);
    res.writeHead(200, {
      'content-type': types[extname(file)] ?? 'application/octet-stream',
    });
    res.end(data);
  } catch {
    res.writeHead(404).end();
  }
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = 'http://127.0.0.1:' + server.address().port;
let browser;
const initial = [
  'apps/#get-the-app',
  'apps/smart-tv/#lg-tvs',
  'apps/smart-tv/#samsung-tvs',
  'reference/stream-expressions/#function-reference',
  'reference/web-app-css/',
  'reference/version-badges/',
  'reference/custom-formatter/',
  'reference/config-expressions/',
  'reference/templates/',
  'guides/groups/',
  'configuration/setup/',
  'reference/addon-protocol/watch-state/',
  'download/',
  'getting-started/',
];

try {
  for (const route of initial) {
    const u = new URL(docs + route, origin);
    const response = await fetch(u);
    assert.equal(response.status, 200, u.pathname);
    const body = await response.text();
    assert.match(body, /<h1(?:\s|>)/, u.pathname + ' must be a rendered guide');
    if (u.hash)
      assert.ok(
        body.includes('id="' + u.hash.slice(1) + '"'),
        'Missing ' + u.pathname + u.hash
      );
  }
  for (const route of initial) {
    const u = new URL(docs + 'pt-br/' + route, origin);
    const response = await fetch(u);
    assert.equal(response.status, 200, u.pathname);
    const body = await response.text();
    assert.match(body, /<html[^>]*lang="pt-BR"/, u.pathname + ' language');
    assert.doesNotMatch(
      body,
      /A tradução desta página ainda não está disponível|Esta tradução está em andamento/
    );
    if (u.hash)
      assert.ok(
        body.includes('id="' + u.hash.slice(1) + '"'),
        'Missing Portuguese anchor ' + u.pathname + u.hash
      );
  }
  const localizedIndex = await (
    await fetch(origin + docs + 'api/search-pt-br')
  ).json();
  assert.equal(localizedIndex.type, 'advanced');
  assert.match(JSON.stringify(localizedIndex), /\/pt-br\//);
  const index = await (await fetch(origin + docs + 'api/search')).json();
  assert.equal(
    index.type,
    'advanced',
    'the packed search index must be a real index'
  );
  for (const where of ['_next/', 'docs/out/', '.env', 'CNAME', 'docs/CNAME']) {
    assert.equal((await fetch(origin + mount + where)).status, 404, where);
  }
  browser = await chromium.launch({
    ...(process.env.DOCS_CHROME
      ? { executablePath: process.env.DOCS_CHROME }
      : {}),
    headless: true,
  });
  for (const [name, viewport] of [
    ['desktop', { width: 1365, height: 820 }],
    ['mobile', { width: 390, height: 844 }],
  ]) {
    const context = await browser.newContext({
      viewport,
      reducedMotion: 'reduce',
      hasTouch: name === 'mobile',
      isMobile: name === 'mobile',
    });
    const page = await context.newPage();
    const errors = [],
      missed = [],
      log = [];
    page.on('console', (m) => {
      if (m.type() === 'error') log.push(m.text().slice(0, 240));
    });
    page.on('pageerror', (err) => errors.push(String(err)));
    page.on('response', (r) => {
      if (r.status() >= 400)
        missed.push(r.status() + ' ' + new URL(r.url()).pathname);
    });
    // The documentation must not require external hosts, private endpoints or
    // a real Venaryo instance. Ordinary outbound links are not clicked here.
    await context.route('**/*', (route) => {
      const u = new URL(route.request().url());
      if (u.protocol === 'http:' || u.protocol === 'https:') {
        if (u.origin !== origin) {
          missed.push('external ' + u.hostname);
          return route.abort();
        }
      }
      return route.continue();
    });
    await page.goto(origin + mount);
    await page.waitForURL(origin + docs);
    await page.getByRole('heading', { level: 1 }).first().waitFor();
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1
      ),
      name + ': horizontal overflow on documentation home'
    );
    const logo = await page
      .locator('nav img, header img')
      .evaluateAll((imgs) =>
        imgs
          .filter((i) => i.getBoundingClientRect().width > 0)
          .every((i) => i.complete && i.naturalWidth > 0)
      );
    assert.ok(logo, name + ': a visible navigation image was not loaded');
    if (process.env.DOCS_EVIDENCE_DIR) {
      await mkdir(process.env.DOCS_EVIDENCE_DIR, { recursive: true });
      await page.screenshot({
        path: resolve(process.env.DOCS_EVIDENCE_DIR, name + '-home.png'),
      });
    }
    // Hit the deep link as the app would, then move around with the real client.
    await page.goto(origin + docs + 'reference/web-app-css/');
    await page.getByRole('heading', { level: 1 }).first().waitFor();
    if (name === 'desktop') {
      await page.keyboard.press('Control+k');
    } else {
      await page
        .getByRole('button', { name: /open search/i })
        .first()
        .click();
    }
    const dialog = page.getByRole('dialog');
    const input = dialog.locator('input').first();
    await input.fill('version badges');
    const result = dialog
      .getByRole('option')
      .filter({ hasText: /version filters and badges/i })
      .first();
    try {
      await result.waitFor({ timeout: 12000 });
    } catch (error) {
      throw new Error(
        name +
          ': search did not return badges. ' +
          JSON.stringify({
            dialog: (await dialog.innerText()).slice(0, 450),
            missed,
            errors,
            log,
          }),
        { cause: error }
      );
    }
    await result.click();
    await dialog.waitFor({ state: 'hidden' });
    await page.waitForURL(
      (url) => url.pathname === docs + 'reference/version-badges/'
    );
    await page
      .getByRole('heading', { level: 1, name: 'Version filters and badges' })
      .waitFor();
    await page.goto(origin + docs + 'apps/');
    await page.getByRole('heading', { level: 1 }).first().waitFor();
    if (name === 'mobile') {
      const toggle = page
        .getByRole('button', {
          name: /open sidebar|toggle sidebar|open navigation/i,
        })
        .first();
      await toggle.click();
      const nav = page.locator('#nd-sidebar-mobile');
      await nav.getByRole('link', { name: /credits and license/i }).click();
      await page.waitForURL((url) => url.pathname === docs + 'credits/');
      await page
        .getByRole('heading', { level: 1, name: /credits and license/i })
        .waitFor();
    }
    // Both languages work at the actual Pages mount. On mobile the switch is
    // visible outside the navigation popover and must work with touch input.
    await page.goto(origin + docs + 'download/?verify=locale#category-tv');
    const switchToPt = page
      .getByRole('button', { name: 'Switch to Portuguese (Brazil)' })
      .first();
    if (name === 'mobile') await switchToPt.tap();
    else await switchToPt.click();
    await page.waitForURL(
      (url) =>
        url.pathname === docs + 'pt-br/download/' &&
        url.search === '?verify=locale' &&
        url.hash === '#category-tv'
    );
    assert.equal(await page.locator('html').getAttribute('lang'), 'pt-BR');
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1
      ),
      name + ': Portuguese overflow'
    );
    await page
      .getByRole('heading', { level: 1, name: /Baixe o Venaryo/ })
      .waitFor();
    if (process.env.DOCS_EVIDENCE_DIR)
      await page.screenshot({
        path: resolve(
          process.env.DOCS_EVIDENCE_DIR,
          name + '-download-ptbr.png'
        ),
      });
    const switchToEn = page
      .getByRole('button', { name: 'Mudar para inglês' })
      .first();
    if (name === 'mobile') await switchToEn.tap();
    else await switchToEn.click();
    await page.waitForURL(
      (url) =>
        url.pathname === docs + 'download/' &&
        url.search === '?verify=locale' &&
        url.hash === '#category-tv'
    );
    assert.equal(await page.locator('html').getAttribute('lang'), 'en');

    await page.goto(origin + docs + 'pt-br/apps/android/');
    if (name === 'desktop') await page.keyboard.press('Control+k');
    else
      await page
        .getByRole('button', { name: /abrir busca/i })
        .first()
        .tap();
    const localizedDialog = page.getByRole('dialog');
    await localizedDialog.locator('input').first().fill('primeiros passos');
    const localizedResult = localizedDialog
      .getByRole('option')
      .filter({ hasText: /primeiros passos/i })
      .first();
    await localizedResult.waitFor({ timeout: 12000 });
    await localizedResult.click();
    await page.waitForURL(
      (url) => url.pathname === docs + 'pt-br/getting-started/'
    );
    await localizedDialog.waitFor({ state: 'hidden' });

    // Existing redirects retain the project mount and mapped heading.
    await page.goto(origin + docs + 'guides/media-server/#profiles-and-pins');
    await page.waitForURL(
      (url) =>
        url.pathname === docs + 'configuration/accounts/' &&
        url.hash === '#profiles-and-pins'
    );
    await page.goto(
      origin + docs + 'pt-br/guides/media-server/#profiles-and-pins'
    );
    await page.waitForURL(
      (url) =>
        url.pathname === docs + 'pt-br/configuration/accounts/' &&
        url.hash === '#profiles-and-pins'
    );
    console.log(
      name +
        ': localized download, search, language switching and redirects passed'
    );
    assert.deepEqual(errors, [], name + ': browser exceptions');
    assert.deepEqual(
      [...new Set(missed)],
      [],
      name + ': missing or remote resources'
    );
    console.log(
      name + ': home, app guides, project assets, navigation and search passed'
    );
    await context.close();
  }
  console.log(
    initial.length + ' app/deep URLs checked, including named anchors.'
  );
} finally {
  await browser?.close();
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
}
