import { chromium } from '../../../demo/node_modules/playwright-core/index.mjs';
import assert from 'node:assert/strict';
const browser = await chromium.launch({
  executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
});
try {
  const page = await browser.newPage({ locale: 'en-US' });
  page.setDefaultTimeout(6000);
  const errors = [];
  let requests = 0;
  page.on('pageerror', (e) => errors.push(e.message));
  // Simulate a translator replacing React-owned text during both transitions.
  page.on('console', (e) => {
    if (e.text().includes('removeChild')) errors.push('removeChild');
  });
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname !== 'localhost') return route.abort();
    const path = url.pathname;
    if (path.endsWith('/accept')) {
      requests++;
      const body = route.request().postDataJSON();
      assert.equal(body.username, 'sample');
      await new Promise((r) => setTimeout(r, 700));
      return route.fulfill({
        status: requests === 1 ? 409 : 200,
        json:
          requests === 1
            ? {
                success: false,
                error: { code: 'USERNAME_TAKEN', message: 'Taken' },
              }
            : { success: true, data: { username: 'sample' } },
      });
    }
    if (path.startsWith('/api/v1/user/invite/')) {
      await new Promise((r) => setTimeout(r, 600));
      return route.fulfill({
        json: { success: true, data: { email: 'sample@example.test' } },
      });
    }
    if (path.startsWith('/api/'))
      return route.fulfill({ json: { success: true, data: {} } });
    if (path.startsWith('/jellyfin/web'))
      return route.fulfill({ body: 'Sign in' });
    return route
      .fulfill({
        path:
          'packages/frontend/dist' +
          (path.startsWith('/invite/') ? '/index.html' : path),
      })
      .catch(() => route.abort());
  });
  await page.goto('http://localhost/invite/fixture');
  const translate = () =>
    page.evaluate(() => {
      const walker = document.createTreeWalker(
        document.querySelector('#root'),
        NodeFilter.SHOW_TEXT
      );
      const nodes = [];
      while (walker.nextNode())
        if (walker.currentNode.textContent.trim())
          nodes.push(walker.currentNode);
      for (const n of nodes) {
        const replacement = document.createElement('font');
        replacement.textContent = n.textContent;
        n.replaceWith(replacement);
      }
    });
  await page.getByText('Checking your invite…').waitFor();
  await translate();
  await page.locator('input#username').fill('Sample');
  assert.equal(await page.locator('#password').count(), 1);
  await page.locator('input#password').fill('fixture-only');
  await page.locator('input#confirm').fill('fixture-only');
  await translate();
  await page.locator('button[type=submit]').click();
  await page.locator('button[aria-busy=true]').waitFor();
  await translate();
  await page
    .getByRole('alert')
    .filter({ hasText: 'That username is already taken.' })
    .waitFor();
  assert.equal(requests, 1);
  await page.locator('button[type=submit]').click();
  await page.waitForURL('**/jellyfin/web/index.html');
  assert.equal(requests, 2);
  assert.deepEqual(errors, []);
  console.log('PASS');
} finally {
  await browser.close();
}
