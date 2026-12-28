import { fork, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { expect, it, beforeAll, afterAll } from 'vitest';

let child: ChildProcess;
let exited: Promise<unknown>;
let origin: string;
let cookie: string;
let uuid: string;
let password: string;
let logs = '';

async function request(path: string, init: RequestInit = {}) {
  const res = await fetch(origin + path, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      ...init.headers,
    },
  });
  return {
    status: res.status,
    body: (await res.json().catch(() => null)) as any,
    headers: res.headers,
  };
}
function post(path: string, body: unknown, admin = false) {
  return request(path, {
    method: 'POST',
    body: JSON.stringify(body),
    headers: admin ? { Cookie: cookie } : {},
  });
}
const adminInvite = (body: unknown) =>
  post('/api/v1/dashboard/invites', body, true);
const check = (token: string) =>
  post('/api/v1/user/invite-link/check', { token });
const accept = (token: string, username: string) =>
  post('/api/v1/user/invite-link/accept', {
    token,
    username,
    password: 'fixture-only-password',
  });
const tokenOf = (link: string) =>
  new URLSearchParams(new URL(link).hash.slice(1)).get('token')!;

beforeAll(async () => {
  child = fork(
    fileURLToPath(
      new URL('../../../test/fixtures/self-pin.mjs', import.meta.url)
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
  child.stdout!.on('data', (v) => {
    logs += String(v);
  });
  child.stderr!.on('data', (v) => {
    logs += String(v);
  });
  exited = once(child, 'exit');
  const data = await Promise.race([
    once(child, 'message').then(
      ([v]) => v as { origin: string; uuid: string; password: string }
    ),
    exited.then(() => {
      throw new Error('Manual invite fixture exited before startup');
    }),
  ]);
  ({ origin, uuid, password } = data);
  const login = await post('/api/v1/auth/login', {
    username: 'admin',
    password: 'mail-test-password',
  });
  expect(login.status).toBe(200);
  cookie = login.headers
    .getSetCookie()
    .find((c) => c.startsWith('aiostreams.session='))!
    .split(';')[0];
}, 60_000);
afterAll(async () => {
  if (child?.connected) child.send('stop');
  if (exited) await exited;
});

it('requires admin, a source profile, and a bounded TTL, independently of SMTP', async () => {
  expect(
    (await post('/api/v1/dashboard/invites', { delivery: 'link' })).status
  ).toBe(401);
  expect((await adminInvite({ delivery: 'link' })).status).toBe(400);
  for (const ttlHours of [0, 169, 1.5, '12'])
    expect((await adminInvite({ delivery: 'link', ttlHours })).status).toBe(
      400
    );
  const source = await request('/api/v1/dashboard/mail/inheritance', {
    method: 'PUT',
    body: JSON.stringify({ uuid, password }),
    headers: { Cookie: cookie },
  });
  expect(source.status).toBe(200);
  const mail = await request('/api/v1/dashboard/mail', {
    headers: { Cookie: cookie },
  });
  expect(mail.body.data.enabled).toBe(false);
  expect(
    (await adminInvite({ email: 'test@example.invalid' })).body.error.code
  ).toBe('MAIL_NOT_ENABLED');
});

it('returns a canonical, fragment-only link once; no host spoofing, token in HTTP path or list', async () => {
  const created = await request('/api/v1/dashboard/invites', {
    method: 'POST',
    headers: {
      Cookie: cookie,
      'X-Forwarded-Host': 'untrusted.example.invalid',
    },
    body: JSON.stringify({ delivery: 'link', ttlHours: 3 }),
  });
  expect(created.status).toBe(201);
  expect(created.headers.get('cache-control')).toBe('no-store');
  const { link, expiresAt, id } = created.body.data;
  expect(new URL(link).origin).toBe('http://127.0.0.1:3000');
  expect(new URL(link).pathname).toBe('/invite/link');
  expect(expiresAt - Date.now()).toBeGreaterThan(3 * 3600000 - 10_000);
  const token = tokenOf(link);
  expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
  const page = await fetch(origin + new URL(link).pathname, {
    headers: { Accept: 'text/html' },
  });
  expect(page.status).toBe(200);
  expect(page.headers.get('cache-control')).toBe('no-store');
  expect(page.headers.get('referrer-policy')).toBe('no-referrer');
  const meta = await check(token);
  expect(meta.status).toBe(200);
  expect(meta.headers.get('cache-control')).toBe('no-store');
  expect(meta.body.data).toMatchObject({ email: null, delivery: 'link' });
  expect((await request('/api/v1/user/invite/' + token)).status).toBe(400);
  const list = await request('/api/v1/dashboard/invites', {
    headers: { Cookie: cookie },
  });
  expect(
    list.body.data.invites.find((i: { id: string }) => i.id === id)
  ).toMatchObject({ delivery: 'link', email: null, status: 'pending' });
  expect(JSON.stringify(list.body)).not.toContain(token);
  expect(logs).not.toContain(token);
  const revoked = await request('/api/v1/dashboard/invites/' + id, {
    method: 'DELETE',
    headers: { Cookie: cookie },
  });
  expect(revoked.status).toBe(200);
  expect((await check(token)).status).toBe(400);
  expect((await accept(token, 'revoked-guest')).status).toBe(400);
});

it('accepts once under concurrent requests and signs in through the existing Jellyfin route', async () => {
  const created = await adminInvite({ delivery: 'link' });
  expect(created.status).toBe(201);
  const token = tokenOf(created.body.data.link);
  const tries = await Promise.all([
    accept(token, 'manual-guest-a'),
    accept(token, 'manual-guest-b'),
  ]);
  expect(tries.map((r) => r.status).sort()).toEqual([201, 400]);
  const winner = tries.find((r) => r.status === 201)!.body.data;
  const auth = await post('/jellyfin/Users/AuthenticateByName', {
    Username: winner.username,
    Pw: 'fixture-only-password',
  });
  expect(auth.status).toBe(200);
  expect(auth.body.User.Name).toBe(winner.username);
  // Enable a local-only fake relay without sending anything. A link-only
  // account still cannot recover by email.
  const mail = await request('/api/v1/dashboard/mail', {
    method: 'PUT',
    headers: { Cookie: cookie },
    body: JSON.stringify({
      enabled: true,
      host: '127.0.0.1',
      port: 9,
      fromAddress: 'test@example.invalid',
    }),
  });
  expect(mail.status).toBe(200);
  const reset = await post(
    '/api/v1/dashboard/invites/users/' + winner.uuid + '/reset-link',
    {},
    true
  );
  expect(reset.status).toBe(400);
  const me = await request('/jellyfin/Users/Me', {
    headers: { 'X-Emby-Token': auth.body.AccessToken },
  });
  expect(me.body.Name).toBe(winner.username);
  expect(me.body.aiostreams.canRecoverPassword).toBe(false);
  const config = await request('/api/v1/user', {
    headers: {
      Authorization:
        'Basic ' +
        Buffer.from(winner.uuid + ':fixture-only-password').toString('base64'),
    },
  });
  expect(config.status).toBe(200);
  expect(config.body.data.userData.parentConfig.uuid).toBe(uuid);
  expect((await check(token)).status).toBe(400);
  expect((await accept(token, 'manual-guest-c')).status).toBe(400);
  expect(logs).not.toContain(token);
});
