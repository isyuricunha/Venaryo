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
const releaseGates = [];
async function bounded(promise, label) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error(label + ' timed out')), 15000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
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
  // A private link can be opened while the previous invitation is still
  // mounted (hash-only navigation). Use real server-issued links and prove
  // that every location change creates an independent form.
  async function issueInvite() {
    const created = await fetch(origin + '/api/v1/dashboard/invites', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: 'aiostreams.session=' + session,
      },
      body: JSON.stringify({ delivery: 'link', ttlHours: 1 }),
    });
    assert.equal(created.status, 201);
    const data = await created.json();
    return new URLSearchParams(new URL(data.data.link).hash.slice(1)).get(
      'token'
    );
  }
  const a = await issueInvite();
  const b = await issueInvite();
  const invalid = '0'.repeat(43);
  const ctx = await browser.newContext({ locale: 'en-US' });
  await restrict(ctx);
  const page = await ctx.newPage();
  page.setDefaultTimeout(15_000);
  page.on('pageerror', (error) => errors.push(error.message));
  const navRequests = [];
  page.on('request', (req) =>
    navRequests.push({
      url: req.url(),
      referrer: req.headers().referer,
    })
  );
  const navigateHash = (value) =>
    page.evaluate((token) => {
      window.location.hash = 'token=' + token;
    }, value);
  const validHeading = () =>
    page.getByRole('heading', { name: 'Create your profile' }).waitFor();
  const emptyFields = () =>
    page.waitForFunction(() =>
      ['username', 'password', 'confirm'].every((id) => {
        const input = document.getElementById(id);
        return input instanceof HTMLInputElement && input.value === '';
      })
    );
  await page.goto(origin + '/invite/link#token=' + invalid);
  await page.getByRole('heading', { name: 'Invite unavailable' }).waitFor();
  await page.evaluate(() => {
    window.__manualInviteDocument = true;
  });
  await navigateHash(a);
  await validHeading();
  await emptyFields();
  assert(await page.evaluate(() => window.__manualInviteDocument === true));

  await page.locator('#username').fill('credentials-from-old-invite');
  await page.locator('#password').fill('fixture-old-password');
  await page.locator('#confirm').fill('fixture-old-password');
  await navigateHash(b);
  await validHeading();
  await emptyFields();
  assert(await page.evaluate(() => window.__manualInviteDocument === true));
  await page.locator('#username').fill('draft-for-b');
  await page.goBack();
  await page.waitForURL('**/invite/link#token=' + a);
  await validHeading();
  await emptyFields();
  await page.locator('#username').fill('draft-for-a');
  await page.goForward();
  await page.waitForURL('**/invite/link#token=' + b);
  await validHeading();
  await emptyFields();
  assert(await page.evaluate(() => window.__manualInviteDocument === true));

  // Deliver an obsolete invalid response only after a new valid link has
  // settled. An aborted fetch is fine; showing its error in B is not.
  const delayedInvalid = '1'.repeat(43);
  let settleCheck;
  const checkHeld = new Promise((resolve) => {
    settleCheck = resolve;
  });
  let releaseCheck;
  const waitCheck = new Promise((resolve) => {
    releaseCheck = resolve;
  });
  releaseGates.push(releaseCheck);
  let doneCheck;
  const checkDone = new Promise((resolve) => {
    doneCheck = resolve;
  });
  await page.route('**/api/v1/user/invite-link/check', async (route) => {
    if (route.request().postDataJSON()?.token !== delayedInvalid)
      return route.continue();
    try {
      const response = await route.fetch();
      settleCheck(response.status());
      await waitCheck;
      await route.fulfill({ response }).catch(() => {});
    } finally {
      settleCheck();
      doneCheck();
    }
  });
  await navigateHash(delayedInvalid);
  assert.equal(await bounded(checkHeld, 'old metadata request'), 400);
  await navigateHash(a);
  await validHeading();
  await emptyFields();
  releaseCheck();
  await bounded(checkDone, 'old metadata completion');
  await validHeading();
  assert.equal(
    await page.getByRole('heading', { name: 'Invite unavailable' }).count(),
    0
  );

  // The real server consumes A, but its successful response is held while
  // B replaces the form. The older callback must not redirect B away.
  let acceptHeldResolve;
  const acceptHeld = new Promise((resolve) => {
    acceptHeldResolve = resolve;
  });
  let acceptRelease;
  const acceptWait = new Promise((resolve) => {
    acceptRelease = resolve;
  });
  releaseGates.push(acceptRelease);
  let acceptDoneResolve;
  const acceptDone = new Promise((resolve) => {
    acceptDoneResolve = resolve;
  });
  await page.route('**/api/v1/user/invite-link/accept', async (route) => {
    const submitted = route.request().postDataJSON();
    if (submitted?.token !== a) return route.continue();
    const response = await route.fetch();
    acceptHeldResolve(response.status());
    await acceptWait;
    const delivered = await route.fulfill({ response }).then(
      () => true,
      () => false
    );
    acceptDoneResolve(delivered);
  });
  await page.locator('#username').fill('old-accepted-invite');
  await page.locator('#password').fill('fixture-old-password');
  await page.locator('#confirm').fill('fixture-old-password');
  await page.getByRole('button', { name: 'Create profile' }).click();
  assert.equal(await bounded(acceptHeld, 'old accept request'), 201);
  await navigateHash(b);
  await validHeading();
  await emptyFields();
  await page.locator('#username').fill('new-current-invite');
  await page.locator('#password').fill('fixture-new-password');
  await page.locator('#confirm').fill('fixture-new-password');
  acceptRelease();
  assert.equal(await bounded(acceptDone, 'old accept response'), true);
  // After A settles, B still owns the form; its user's chosen fields survive.
  await page.waitForTimeout(150);
  assert.equal(new URL(page.url()).hash, '#token=' + b);
  assert.equal(
    await page.locator('#username').inputValue(),
    'new-current-invite'
  );
  assert.equal(
    await page.locator('#password').inputValue(),
    'fixture-new-password'
  );
  assert(await page.evaluate(() => window.__manualInviteDocument === true));
  const bRequest = page.waitForRequest(
    (req) =>
      new URL(req.url()).pathname === '/api/v1/user/invite-link/accept' &&
      req.postDataJSON()?.token === b
  );
  await page.getByRole('button', { name: 'Create profile' }).click();
  const sent = (await bRequest).postDataJSON();
  assert.equal(sent.username, 'new-current-invite');
  assert.equal(sent.password, 'fixture-new-password');
  await page.waitForURL('**/jellyfin/web/index.html');
  assert(
    navRequests.every((r) =>
      [a, b, invalid, delayedInvalid].every(
        (t) => !r.url.includes(t) && !(r.referrer || '').includes(t)
      )
    )
  );
  await ctx.close();
  assert.deepEqual(errors, []);
  console.log(
    'PASS: real manual invite UI, clipboard, two locales/layouts, current account creation, replay, hash navigation, stale check/accept and URL/referrer protection'
  );
} finally {
  releaseGates.forEach((release) => release());
  await browser?.close();
  if (child.connected) child.send('stop');
  await exited;
}
