// Run against the built web client. All server responses and pictures are synthetic.
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { extname, resolve, sep } from 'node:path';
import { chromium } from '../../../demo/node_modules/playwright-core/index.mjs';

const dist = resolve(process.env.WEB_DIST ?? 'packages/web/dist');
const browser = await chromium.launch({
  ...(process.env.CHROMIUM_PATH && {
    executablePath: process.env.CHROMIUM_PATH,
  }),
  args: ['--no-sandbox', '--disable-background-networking'],
});
const base = 'http://reading-fixture.invalid';
const description = (
  'A história acompanha uma família em uma aventura cheia de descobertas. ' +
  'O cenário muda enquanto cada personagem encontra novos desafios e tenta voltar para casa. '
).repeat(8);
const item = {
  Id: 'fictional-title',
  Name: 'Aventura de Inverno',
  Type: 'Movie',
  ProductionYear: 2026,
  OfficialRating: '12',
  RunTimeTicks: 60000000000,
  CommunityRating: 7.4,
  Genres: ['Aventura', 'Comédia', 'Família'],
  Taglines: ['Uma aventura cheia de surpresas.'],
  Overview: description,
  BackdropImageTags: ['bright'],
  ImageTags: { Primary: 'poster', Thumb: 'bright' },
  UserData: {},
  PrimaryImageAspectRatio: 2 / 3,
};
const artwork = (
  bright
) => `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720">
<defs><linearGradient id="sky"><stop stop-color="${bright ? '#fff' : '#101820'}"/><stop offset=".5" stop-color="${bright ? '#8ce7ff' : '#14293a'}"/><stop offset="1" stop-color="${bright ? '#008bff' : '#000'}"/></linearGradient></defs>
<rect width="1280" height="720" fill="url(#sky)"/>
<circle cx="940" cy="185" r="110" fill="${bright ? '#fff' : '#26425a'}"/>
</svg>`;
const mime = {
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
  '.html': 'text/html',
};
const passed = [];
try {
  for (const [width, height, tv, bright] of [
    [1304, 768, false, true],
    [390, 844, false, true],
    [320, 640, false, false],
    [1280, 720, true, true],
    [1920, 1080, true, false],
  ]) {
    const kind = width === 390 || width === 1920 ? 'Series' : 'Movie';
    const fixture =
      kind === 'Series'
        ? {
            ...item,
            Type: kind,
            Status: 'Continuing',
            Genres:
              width === 1920 ? ['Anime', 'Aventura'] : ['Drama', 'Comédia'],
          }
        : item;
    const context = await browser.newContext({
      viewport: { width, height },
      locale: 'pt-BR',
      reducedMotion: 'reduce',
      isMobile: width < 600,
      hasTouch: width < 600,
      serviceWorkers: 'block',
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.routeWebSocket('**/socket*', () => {});
    await page.addInitScript(
      ({ tv }) => {
        if (tv)
          window.webOSSystem = {
            deviceInfo: JSON.stringify({
              modelName: 'Fixture',
              platformVersion: 'synthetic',
            }),
          };
        localStorage.setItem(
          'jellyfin_credentials',
          JSON.stringify({
            Servers: [
              {
                Id: 'fixture',
                ManualAddress: location.origin + '/jellyfin',
                UserId: 'profile',
                AccessToken: 'fixture',
                DateLastAccessed: 0,
                LastConnectionMode: 2,
              },
            ],
          })
        );
      },
      { tv }
    );
    await context.route('**/*', async (route) => {
      const u = new URL(route.request().url()),
        p = u.pathname;
      if (u.origin !== base) return route.abort('blockedbyclient');
      const json = (data, status = 200) =>
        route.fulfill({ json: data, status });
      if (p === '/jellyfin/web/' || p === '/jellyfin/web')
        return route.fulfill({
          contentType: 'text/html',
          body: readFileSync(resolve(dist, 'index.html')),
        });
      if (p.startsWith('/jellyfin-web/')) {
        const f = resolve(dist, '.' + p.slice('/jellyfin-web'.length));
        if (!f.startsWith(dist + sep) || !existsSync(f))
          return route.fulfill({ status: 404, body: '' });
        return route.fulfill({
          contentType: mime[extname(f)] || 'application/octet-stream',
          body: readFileSync(f),
        });
      }
      if (p.includes('/Images/'))
        return route.fulfill({
          contentType: 'image/svg+xml',
          body: artwork(bright),
        });
      if (p.endsWith('/System/Info/Public') || p.endsWith('/System/Info'))
        return json({
          Id: 'fixture',
          ServerName: 'Fixture',
          StartupWizardCompleted: true,
          aiostreams: { features: {} },
        });
      if (p.endsWith('/Users/Me') || p.endsWith('/Users/profile'))
        return json({
          Id: 'profile',
          Name: 'Profile',
          ServerId: 'fixture',
          Policy: { EnableMediaPlayback: true },
          Configuration: {},
        });
      if (p.includes('/DisplayPreferences'))
        return json({
          Id: 'web',
          CustomPrefs: { heroMode: tv ? 'corner' : 'rotate' },
        });
      if (p.endsWith('/Access')) return json({ reason: null });
      if (p.endsWith('/AIOStreams/Users') || p.endsWith('/Users/Public'))
        return json([]);
      if (p.endsWith('/UserViews'))
        return json({
          Items: [
            {
              Id: 'library',
              Name: 'Movies',
              Type: 'CollectionFolder',
              CollectionType: kind === 'Series' ? 'tvshows' : 'movies',
            },
          ],
          TotalRecordCount: 1,
        });
      if (
        p.endsWith('/Items') &&
        (u.searchParams.get('Ids') ||
          u.searchParams.get('ParentId') === 'library')
      )
        return json({ Items: [fixture], TotalRecordCount: 1 });
      return json({ Items: [], TotalRecordCount: 0 });
    });
    await page.goto(base + '/jellyfin/web/#/item/fictional-title');
    const heading = page.locator('[data-ui=item-heading]');
    await heading.waitFor({ timeout: 20000 }).catch(async (e) => {
      throw Error(
        e.message +
          ' ' +
          (await page.locator('body').innerText()).slice(0, 500) +
          ' ' +
          errors.join('; ')
      );
    });
    await page
      .locator('[data-ui=item-backdrop-image]')
      .first()
      .evaluate((img) => img.decode());
    await page.waitForFunction(() => {
      const img = document.querySelector('[data-ui=item-backdrop-image]');
      return img && getComputedStyle(img).opacity === '1';
    });
    if (tv)
      assert.equal(
        (await page.locator('html').getAttribute('data-tv')) !== null,
        true
      );
    const surface = page.locator(
      '[data-ui=item-header] .media-reading-surface'
    );
    const overview = heading.locator('[data-ui=overview] p').first();
    const read = heading.locator('[data-ui=overview-more]');
    await read.waitFor();
    assert.equal(await surface.count(), 1);
    assert.equal(
      await surface.evaluate(
        (el) => getComputedStyle(el, '::before').pointerEvents
      ),
      'none'
    );
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1
      ),
      'no horizontal overflow'
    );
    const out = process.env.EVIDENCE_DIR;
    const tag = `${width}x${height}-${tv ? 'tv' : 'web'}-${bright ? 'bright' : 'dark'}`;
    if (out) await page.screenshot({ path: `${out}/${tag}.png` });

    // Remove existing broad art shades and force an entirely white underlay.
    // This bounds the contrast of the new local surface in the worst case.
    const worstCase = await page.addStyleTag({
      content: `
      html, body, [data-ui=item-page] { background: white !important; }
      [data-ui=item-backdrop], [data-ui=item-backdrop-shade] { visibility:hidden !important; }
      [data-ui=item-heading] { animation:none !important; }
    `,
    });
    const bounds = await overview.boundingBox();
    assert.ok(bounds && bounds.width > 0 && bounds.height > 0);
    const fg = await overview.evaluate((el) => getComputedStyle(el).color);
    assert.match(fg, /rgba?\(/);
    const shotStyle = await page.addStyleTag({
      content:
        '[data-ui=item-heading] [data-ui=overview] { visibility:hidden !important; }',
    });
    const buffer = await page.screenshot();
    await shotStyle.evaluate((el) => el.remove());
    const minContrast = await page.evaluate(
      async ({ bounds, fg, png }) => {
        const img = new Image();
        img.src = 'data:image/png;base64,' + png;
        await img.decode();
        const canvas = document.createElement('canvas');
        canvas.width = img.width;
        canvas.height = img.height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0);
        const channels = fg.match(/[\d.]+/g).map(Number),
          a = channels[3] ?? 1;
        const luminance = (rgb) =>
          rgb
            .map((x) => x / 255)
            .map((x) =>
              x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4
            )
            .reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
        let min = Infinity,
          n = 0;
        for (
          let y = Math.max(0, Math.ceil(bounds.y + 1));
          y < Math.min(img.height, bounds.y + bounds.height - 1);
          y += 4
        )
          for (
            let x = Math.max(0, Math.ceil(bounds.x + 1));
            x < Math.min(img.width, bounds.x + bounds.width - 1);
            x += 4
          ) {
            const bg = [...ctx.getImageData(x, y, 1, 1).data].slice(0, 3);
            const front = bg.map((v, i) => v * (1 - a) + channels[i] * a);
            const l1 = luminance(front),
              l2 = luminance(bg);
            min = Math.min(
              min,
              (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
            );
            n++;
          }
        return { min, n };
      },
      { bounds, fg, png: buffer.toString('base64') }
    );
    assert.ok(
      minContrast.n > 0 && minContrast.min >= 4.5,
      `${tag} contrast ${JSON.stringify(minContrast)}`
    );
    await read.focus();
    await page.keyboard.press('Enter');
    const full = page.locator('[data-ui=overview-text]');
    await full.waitFor();
    assert.equal(await full.textContent(), description);
    if (out) await page.screenshot({ path: `${out}/${tag}-full.png` });
    await page.keyboard.press('Escape');
    await full.waitFor({ state: 'detached' });
    assert.ok(
      await read.evaluate((el) => el === document.activeElement),
      'restore focus after reading'
    );
    await worstCase.evaluate((el) => el.remove());
    // The real Home route also renders the rotating or following/corner hero.
    await page.goto(base + '/jellyfin/web/#/');
    const hero = page
      .locator('[data-ui=hero] .media-reading-surface [data-ui=hero-overview]')
      .first();
    await hero.waitFor({ timeout: 15000 });
    assert.ok((await hero.textContent()).includes('A história acompanha'));
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1
      ),
      'home no overflow'
    );
    if (out) await page.screenshot({ path: `${out}/${tag}-home.png` });
    assert.deepEqual(errors, []);
    passed.push({
      tag,
      kind,
      contrast: minContrast.min.toFixed(2),
      samples: minContrast.n,
      focusRestored: true,
      homeHero: true,
    });
    console.log(JSON.stringify(passed.at(-1)));
    await context.close();
  }
} finally {
  await browser.close();
}
console.log(`Passed ${passed.length} synthetic viewports`);
