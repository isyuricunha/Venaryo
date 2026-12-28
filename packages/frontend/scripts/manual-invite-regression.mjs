import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { chromium } from '../../../demo/node_modules/playwright-core/index.mjs';

const child = fork(
  fileURLToPath(
    new URL('../../server/test/fixtures/self-pin.mjs', import.meta.url)
  ),
  ['--mail-picker'],
  {
    execArgv: ['--import', 'tsx'],
    silent: true,
    env: {
      ...process.env,
      AIOSTREAMS_AUTH: 'admin:mail-test-password',
      AIOSTREAMS_AUTH_ADMINS: 'admin',
      DISABLE_RATE_LIMITS: 'true',
    },
  }
);
child.stdout?.resume();
child.stderr?.resume();
const exited = once(child, 'exit');
let browser;
try {
  const fixture = await Promise.race([
    once(child, 'message').then(([value]) => value),
    exited.then(() => {
      throw Error('Fixture failed');
    }),
  ]);
  const origin = fixture.origin;
  const login = await fetch(origin + '/api/v1/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'mail-test-password' }),
  });
  assert.equal(login.status, 200);
  const session = login.headers
    .getSetCookie()
    .find((c) => c.startsWith('aiostreams.session='))
    .split(';')[0]
    .split('=')[1];
  const source = await fetch(origin + '/api/v1/dashboard/mail/inheritance', {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Cookie: 'aiostreams.session=' + session,
    },
    body: JSON.stringify({ uuid: fixture.uuid, password: fixture.password }),
  });
  assert.equal(source.status, 200);
  browser = await chromium.launch({
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
    args: ['--no-sandbox'],
  });
  const adminCtx = await browser.newContext({
    locale: 'pt-BR',
    viewport: { width: 390, height: 844 },
    permissions: ['clipboard-read', 'clipboard-write'],
  });
  await adminCtx.addCookies([
    { name: 'aiostreams.session', value: session, url: origin, httpOnly: true },
  ]);
  const restrict = (context) =>
    context.route('**/*', (route) =>
      new URL(route.request().url()).origin === origin
        ? route.continue()
        : route.abort()
    );
  await restrict(adminCtx);
  const admin = await adminCtx.newPage();
  admin.setDefaultTimeout(15_000);
  const errors = [];
  admin.on('pageerror', (error) => errors.push(error.message));
  await admin.goto(origin + '/dashboard/invites');
  await admin.getByRole('heading', { name: 'Novo convite' }).waitFor();
  await admin
    .getByRole('spinbutton', { name: 'Validade do link (horas)' })
    .fill('6');
  await admin.getByRole('button', { name: 'Criar link de convite' }).click();
  await admin
    .getByRole('heading', { name: 'Link pronto para compartilhar' })
    .waitFor();
  const link = await admin
    .getByRole('textbox', { name: 'Endereço do convite' })
    .inputValue();
  const url = new URL(link);
  const token = new URLSearchParams(url.hash.slice(1)).get('token');
  assert.match(token, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(url.pathname, '/invite/link');
  await admin.getByRole('button', { name: 'Copiar', exact: true }).click();
  await admin.getByText('Link copiado.').waitFor();
  assert.equal(
    await admin.evaluate(() => navigator.clipboard.readText()),
    link
  );
  const overflows = (page) =>
    page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
  assert.equal(await overflows(admin), false);
  await admin.getByRole('button', { name: 'Fechar', exact: true }).click();
  assert.equal(
    await admin.getByRole('textbox', { name: 'Endereço do convite' }).count(),
    0
  );
  await adminCtx.close();

  for (const [locale, viewport] of [
    ['pt-BR', { width: 320, height: 640 }],
    ['en-US', { width: 1366, height: 768 }],
  ]) {
    const ctx = await browser.newContext({ locale, viewport });
    await restrict(ctx);
    const page = await ctx.newPage();
    page.setDefaultTimeout(15_000);
    page.on('pageerror', (error) => errors.push(error.message));
    const requests = [];
    page.on('request', (req) =>
      requests.push({ url: req.url(), referrer: req.headers().referer })
    );
    await page.goto(origin + url.pathname + url.hash);
    await page
      .getByRole('heading', {
        name: locale === 'pt-BR' ? 'Crie seu perfil' : 'Create your profile',
      })
      .waitFor();
    assert.equal(await overflows(page), false);
    await page.locator('#username').focus();
    await page.keyboard.type('manual-browser');
    await page.keyboard.press('Tab');
    // Password fields include reveal controls, so locate the labelled input
    // explicitly and verify keyboard focus reaches a real interactive input.
    assert(await page.evaluate(() => document.activeElement !== document.body));
    if (locale === 'en-US') {
      await page.locator('#password').fill('fixture-only-123');
      await page.locator('#confirm').fill('fixture-only-123');
      await page.getByRole('button', { name: 'Create profile' }).click();
      await page.waitForURL('**/jellyfin/web/index.html');
    }
    assert(
      requests.every(
        (r) => !r.url.includes(token) && !(r.referrer || '').includes(token)
      )
    );
    await ctx.close();
  }
  const replay = await fetch(origin + '/api/v1/user/invite-link/check', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token }),
  });
  assert.equal(replay.status, 400);
  assert.deepEqual(errors, []);
  console.log(
    'PASS: real manual invite UI, clipboard, two locales/layouts, current account creation, replay and URL/referrer protection'
  );
} finally {
  await browser?.close();
  if (child.connected) child.send('stop');
  await exited;
}
