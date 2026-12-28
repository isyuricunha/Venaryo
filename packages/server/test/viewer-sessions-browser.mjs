// Built-client acceptance checks. The fixture uses only disposable users.
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath, pathToFileURL } from 'node:url';

const modulePath = process.env.PLAYWRIGHT_CORE
  ? pathToFileURL(process.env.PLAYWRIGHT_CORE).href
  : new URL(
      '../../../demo/node_modules/playwright-core/index.mjs',
      import.meta.url
    ).href;
const { chromium } = await import(modulePath);
const child = fork(
  fileURLToPath(new URL('fixtures/self-pin.mjs', import.meta.url)),
  ['--gateway-fixture'],
  {
    execArgv: ['--import', 'tsx'],
    silent: true,
    cwd: fileURLToPath(new URL('..', import.meta.url)),
  }
);
child.stdout.resume();
child.stderr.resume();
const exited = once(child, 'exit');
let browser;
try {
  const fixture = await Promise.race([
    once(child, 'message').then(([f]) => f),
    exited.then(() => {
      throw new Error('Fixture exited');
    }),
  ]);
  const base = fixture.origin + '/jellyfin';
  async function login(name, pin, device) {
    const response = await fetch(base + '/Users/AuthenticateByName', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `MediaBrowser Client="Chromium fixture", Device="${device}", DeviceId="${device}", Version="1.0"`,
      },
      body: JSON.stringify({
        Username: fixture.uuid + '/' + name,
        Pw: fixture.password + '/' + pin,
      }),
    });
    assert.equal(response.status, 200);
    return response.json();
  }
  const getUser = (token) =>
    fetch(base + '/Users/Me', { headers: { 'X-Emby-Token': token } });
  const errors = [];
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    headless: true,
    args: ['--disable-dev-shm-usage', '--no-sandbox'],
  });
  async function view(session, width) {
    const context = await browser.newContext({
      locale: 'pt-BR',
      viewport: { width, height: 760 },
    });
    await context.route('**/*', (route) =>
      new URL(route.request().url()).origin === fixture.origin ||
      route.request().url().startsWith('data:')
        ? route.continue()
        : route.abort()
    );
    const page = await context.newPage();
    page.on('pageerror', (error) => errors.push(error.name));
    await page.addInitScript(
      ({ base, session }) => {
        if (sessionStorage.getItem('devices-ready')) return;
        sessionStorage.setItem('devices-ready', '1');
        localStorage.setItem(
          'jellyfin_credentials',
          JSON.stringify({
            Servers: [
              {
                Id: session.ServerId || session.User.ServerId,
                ManualAddress: base,
                AccessToken: session.AccessToken,
                UserId: session.User.Id,
                DateLastAccessed: 0,
                LastConnectionMode: 2,
              },
            ],
          })
        );
      },
      { base, session }
    );
    await page.goto(base + '/web/#/settings?tab=account', {
      waitUntil: 'domcontentloaded',
    });
    await page
      .getByRole('button', { name: 'Gerenciar dispositivos', exact: true })
      .click();
    const dialog = page.getByRole('dialog');
    await dialog.waitFor();
    const bounds = await dialog.boundingBox();
    assert(
      bounds && bounds.x >= -1 && bounds.x + bounds.width <= width + 1,
      'Dialog must fit viewport'
    );
    return { context, page, dialog };
  }
  const current = await login('Viewer', fixture.current, 'Telefone atual');
  const second = await login('Viewer', fixture.current, 'Notebook remoto');
  const sibling = await login('Sibling', fixture.sibling, 'TV de outro perfil');
  const desktop = await view(current, 1366);
  await desktop.dialog.getByText('Telefone atual', { exact: true }).waitFor();
  await desktop.dialog.getByText('Notebook remoto', { exact: true }).waitFor();
  assert.equal(
    await desktop.dialog
      .getByText('TV de outro perfil', { exact: true })
      .count(),
    0
  );
  const row = desktop.dialog
    .getByText('Notebook remoto', { exact: true })
    .locator('xpath=ancestor::div[contains(@class,"rounded-xl")][1]');
  await row.getByRole('button', { name: 'Sair', exact: true }).click();
  await desktop.dialog
    .getByRole('button', { name: 'Confirmar saída', exact: true })
    .click();
  await desktop.dialog
    .getByText('Notebook remoto', { exact: true })
    .waitFor({ state: 'hidden' });
  assert.equal((await getUser(second.AccessToken)).status, 401);
  assert.equal((await getUser(current.AccessToken)).status, 200);
  assert.equal((await getUser(sibling.AccessToken)).status, 200);
  await desktop.context.close();

  const owner = await login('Fixture owner', fixture.ownerPin, 'Admin móvel');
  const mobile = await view(owner, 320);
  await mobile.dialog.getByText('Este dispositivo', { exact: true }).waitFor();
  await mobile.dialog
    .getByText('TV de outro perfil', { exact: true })
    .waitFor();
  assert(
    await mobile.dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 2),
    'No horizontal dialog overflow'
  );
  await mobile.dialog
    .getByRole('button', { name: 'Sair de todos os outros dispositivos' })
    .click();
  await mobile.dialog
    .getByRole('button', { name: 'Confirmar saída', exact: true })
    .click();
  await mobile.dialog
    .getByText('TV de outro perfil', { exact: true })
    .waitFor({ state: 'hidden' });
  assert.equal((await getUser(owner.AccessToken)).status, 200);
  assert.equal((await getUser(sibling.AccessToken)).status, 401);
  await mobile.context.close();

  const legacyUser = await getUser(fixture.legacyToken);
  assert.equal(legacyUser.status, 200);
  const legacy = await view(
    {
      User: await legacyUser.json(),
      AccessToken: fixture.legacyToken,
      ServerId: owner.ServerId,
    },
    390
  );
  await legacy.dialog
    .getByText(
      'Saia e entre novamente para gerenciar os dispositivos desta conta.',
      { exact: true }
    )
    .waitFor();
  assert.equal(
    await legacy.dialog
      .getByRole('button', { name: 'Sair de todos os outros dispositivos' })
      .count(),
    0
  );
  await legacy.context.close();
  assert.deepEqual(errors, []);
  console.log(
    'PASS: PT-BR desktop/profile revocation, 320px owner revoke-others, legacy 390px, no uncaught errors.'
  );
} finally {
  await browser?.close();
  if (child.connected) child.send('stop');
  await exited;
}
