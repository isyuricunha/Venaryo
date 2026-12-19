import { fork } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { expect, it, beforeAll, afterAll } from 'vitest';

type Fixture = {
  origin: string;
  uuid: string;
  password: string;
  apiKey: string;
};

function startFixture() {
  const child = fork(
    fileURLToPath(
      new URL('../../../test/fixtures/self-pin.mjs', import.meta.url)
    ),
    [],
    {
      execArgv: ['--import', 'tsx'],
      silent: true,
      env: {
        ...process.env,
        AIOSTREAMS_AUTH: 'admin:discord-test-password',
        AIOSTREAMS_AUTH_ADMINS: 'admin',
        DISABLE_RATE_LIMITS: 'true',
      },
    }
  );
  let logs = '';
  child.stdout!.on('data', (chunk) => {
    logs += String(chunk);
  });
  child.stderr!.on('data', (chunk) => {
    logs += String(chunk);
  });
  const exit = once(child, 'exit');
  const ready = Promise.race([
    once(child, 'message').then(([value]) => value as Fixture),
    exit.then(() => {
      throw new Error(`discord fixture exited before startup:\n${logs}`);
    }),
  ]);
  return {
    child,
    ready,
    logs: () => logs,
    async stop() {
      if (child.connected)
        await new Promise<void>((resolve) =>
          child.send('stop', () => resolve())
        );
      await exit;
    },
  };
}

let fixture: ReturnType<typeof startFixture>;
let origin: string;
let adminCookie = '';

/** Follows nothing: returns the 3xx itself so the redirect target is assertable. */
async function redirectOf(
  path: string,
  init: RequestInit = {}
): Promise<{ status: number; location: string; setCookie: string[] }> {
  const response = await fetch(`${origin}${path}`, {
    redirect: 'manual',
    ...init,
  });
  return {
    status: response.status,
    location: response.headers.get('location') ?? '',
    setCookie: response.headers.getSetCookie?.() ?? [],
  };
}

async function request(
  path: string,
  init: RequestInit = {}
): Promise<{ status: number; body: any; setCookie: string[] }> {
  const response = await fetch(`${origin}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      ...(init.headers ?? {}),
    },
  });
  const body = await response.json().catch(() => null);
  return {
    status: response.status,
    body,
    setCookie: response.headers.getSetCookie?.() ?? [],
  };
}

beforeAll(async () => {
  fixture = startFixture();
  const message = await fixture.ready;
  origin = message.origin;
  const login = await request('/api/v1/auth/login', {
    method: 'POST',
    body: JSON.stringify({
      username: 'admin',
      password: 'discord-test-password',
    }),
  });
  expect(login.status).toBe(200);
  const cookie = login.setCookie.find((c) =>
    c.startsWith('aiostreams.session=')
  );
  expect(cookie, 'no session cookie from login').toBeTruthy();
  adminCookie = cookie!.split(';')[0];
});

afterAll(async () => {
  await fixture.stop();
});

it('saves Discord OAuth settings and masks the secret', async () => {
  const save = await request('/api/v1/dashboard/discord', {
    method: 'PUT',
    headers: { Cookie: adminCookie },
    body: JSON.stringify({
      enabled: true,
      clientId: '1234567890123456789',
      clientSecret: 'discord-secret-never-echoed',
      guildId: '999888777666555444',
      allowedRoleIds: '111222333444555666',
      maxAccounts: 25,
    }),
  });
  expect(save.status).toBe(200);

  const read = await request('/api/v1/dashboard/discord', {
    headers: { Cookie: adminCookie },
  });
  expect(read.status).toBe(200);
  expect(read.body.data.enabled).toBe(true);
  expect(read.body.data.clientId).toBe('1234567890123456789');
  expect(read.body.data.hasSecret).toBe(true);
  // The secret is never echoed back, in any shape.
  expect(JSON.stringify(read.body)).not.toContain(
    'discord-secret-never-echoed'
  );
});

it('start redirects to the Discord consent screen only when configured', async () => {
  // Disabled: same generic failure the callback uses.
  await request('/api/v1/dashboard/discord', {
    method: 'PUT',
    headers: { Cookie: adminCookie },
    body: JSON.stringify({ enabled: false }),
  });
  const off = await redirectOf('/api/v1/auth/discord/start');
  expect(off.status).toBe(302);
  expect(off.location).toContain('#discord-error');

  await request('/api/v1/dashboard/discord', {
    method: 'PUT',
    headers: { Cookie: adminCookie },
    body: JSON.stringify({ enabled: true }),
  });
  const on = await redirectOf('/api/v1/auth/discord/start');
  expect(on.status).toBe(302);
  expect(on.location).toContain('https://discord.com/oauth2/authorize');
  expect(on.location).toContain('client_id=1234567890123456789');
  expect(on.location).toContain('guilds.members.read');
  expect(on.location).toContain('state=');
  // The state binding is an httpOnly cookie scoped to the Discord paths.
  expect(on.setCookie.some((c) => c.startsWith('aiostreams.discord='))).toBe(
    true
  );
});

it('callback refuses a wrong issuer without touching Discord', async () => {
  const result = await redirectOf(
    '/api/v1/auth/discord/callback?iss=https://evil.example&code=abc&state=whatever'
  );
  expect(result.status).toBe(302);
  expect(result.location).toContain('#discord-error');
});

it('callback refuses a state that does not match the bound cookie', async () => {
  const result = await redirectOf(
    '/api/v1/auth/discord/callback?iss=https://discord.com&code=abc&state=forged'
  );
  expect(result.status).toBe(302);
  expect(result.location).toContain('#discord-error');
});

it('callback refuses when the user denies consent', async () => {
  // A real start binds a cookie; the denied-consent answer must still be
  // generic and land on the same error fragment.
  await redirectOf('/api/v1/auth/discord/start');
  const result = await redirectOf(
    '/api/v1/auth/discord/callback?iss=https://discord.com&error=access_denied&error_description=denied&state=forged'
  );
  expect(result.status).toBe(302);
  expect(result.location).toContain('#discord-error');
  expect(result.location).not.toContain('denied');
});

it('rejects incomplete role IDs and refuses to move a saved secret to another application', async () => {
  for (const body of [
    { allowedRoleIds: 'invalid' },
    { clientId: '777777777777777777' },
  ]) {
    const saved = await request('/api/v1/dashboard/discord', {
      method: 'PUT',
      headers: { Cookie: adminCookie },
      body: JSON.stringify(body),
    });
    expect(saved.status).toBe(400);
  }
  const current = await request('/api/v1/dashboard/discord', {
    headers: { Cookie: adminCookie },
  });
  expect(current.body.data.clientId).toBe('1234567890123456789');
  expect(current.body.data.allowedRoleIds).toBe('111222333444555666');
});
