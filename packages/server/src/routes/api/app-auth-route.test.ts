import { fork } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

/*
 * The app half of a Discord sign-in, end to end against a real server process
 * with a mocked Discord API: the callback hands a code through aiostreams://,
 * and the code redeems once for a token that works on the mount it names.
 */

const DISCORD_USER = {
  id: '987654321098765432',
  username: 'TestNoble',
  email: 'noble@example.com',
  verified: true,
};

type GateState = { member?: unknown; user?: unknown };
let gateState: GateState = {};

const discordMock: Server = createServer((req, res) => {
  const url = req.url ?? '';
  const reply = (status: number, body: unknown) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  if (url.includes('/oauth2/token'))
    return reply(200, { access_token: 'mock' });
  if (url.includes('/users/@me/guilds/')) return reply(200, gateState.member);
  if (url.includes('/users/@me')) return reply(200, gateState.user);
  return reply(404, { message: 'not found' });
});

function passingMember() {
  return {
    user: { id: DISCORD_USER.id },
    nick: null,
    roles: ['1517590731638833423'],
    pending: false,
  };
}

function startFixture(discordUrl: string) {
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
        AIOSTREAMS_AUTH: 'admin:app-exchange-password',
        AIOSTREAMS_AUTH_ADMINS: 'admin',
        DISABLE_RATE_LIMITS: 'true',
        AIOSTREAMS_DISCORD_API_URL: discordUrl,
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
    once(child, 'message').then(
      ([value]) =>
        value as {
          origin: string;
          uuid: string;
          password: string;
          ownerPin: string;
        }
    ),
    exit.then(() => {
      throw new Error(`fixture exited:\n${logs}`);
    }),
  ]);
  return {
    child,
    ready,
    logs: () => logs,
    async stop() {
      if (child.connected)
        await new Promise<void>((r) => child.send('stop', () => r()));
      await exit;
    },
  };
}

let fixture: ReturnType<typeof startFixture>;
let origin = '';
let adminCookie = '';

async function request(
  path: string,
  init: RequestInit = {}
): Promise<{
  status: number;
  body: any;
  setCookie: string[];
  headers: Headers;
}> {
  const response = await fetch(`${origin}${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init.headers ?? {}) },
  });
  const body = await response.json().catch(() => null);
  return {
    status: response.status,
    body,
    setCookie: response.headers.getSetCookie?.() ?? [],
    headers: response.headers,
  };
}

/** Runs start and the callback the way a browser would, for one app sign-in. */
async function appCallback(
  challenge: string,
  client = 'android'
): Promise<{ status: number; location: string }> {
  const start = await fetch(
    `${origin}/api/v1/auth/discord/start?next=${encodeURIComponent(
      '/jellyfin/u/stream/web/'
    )}&client=${client}&code_challenge=${encodeURIComponent(challenge)}`,
    { redirect: 'manual' }
  );
  const cookies = (start.headers.getSetCookie?.() ?? [])
    .map((c) => c.split(';')[0])
    .join('; ');
  const authorize = start.headers.get('location') ?? '';
  const state = new URL(authorize, origin).searchParams.get('state') ?? '';
  const callback = await fetch(
    `${origin}/api/v1/auth/discord/callback?iss=https://discord.com&code=mock-code&state=${encodeURIComponent(
      state
    )}`,
    { redirect: 'manual', headers: cookies ? { Cookie: cookies } : {} }
  );
  return {
    status: callback.status,
    location: callback.headers.get('location') ?? '',
  };
}

function newVerifier(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString('base64url');
  return {
    verifier,
    challenge: createHash('sha256').update(verifier).digest('base64url'),
  };
}

beforeAll(async () => {
  discordMock.listen(0);
  await once(discordMock, 'listening');
  const address = discordMock.address();
  if (typeof address !== 'object' || !address)
    throw new Error('mock Discord did not bind');
  const discordOrigin = `http://127.0.0.1:${address.port}`;

  fixture = startFixture(discordOrigin);
  const message = await fixture.ready;
  origin = message.origin;

  const login = await request('/api/v1/auth/login', {
    method: 'POST',
    body: JSON.stringify({
      username: 'admin',
      password: 'app-exchange-password',
    }),
  });
  const cookie = login.setCookie.find((c) =>
    c.startsWith('aiostreams.session=')
  );
  adminCookie = cookie?.split(';')[0] ?? '';

  await request('/api/v1/dashboard/discord', {
    method: 'PUT',
    headers: { Cookie: adminCookie },
    body: JSON.stringify({
      enabled: true,
      clientId: '1234567890123456789',
      clientSecret: 'gate-secret-value',
      guildId: '1517562076317487205',
      allowedRoleIds: '1517590731638833423',
      maxAccounts: 0,
    }),
  });
  const snapshot = await request('/api/v1/dashboard/mail/inheritance', {
    method: 'PUT',
    headers: { Cookie: adminCookie },
    body: JSON.stringify({ uuid: message.uuid, password: message.password }),
  });
  expect(snapshot.status).toBe(200);
});

afterAll(async () => {
  await fixture.stop();
  discordMock.close();
});

describe('app sign-in exchange (mocked Discord API)', () => {
  beforeEach(() => {
    gateState = { member: passingMember(), user: DISCORD_USER };
  });

  it('hands a code to the app and redeems it for a token that works', async () => {
    const { verifier, challenge } = newVerifier();
    const callback = await appCallback(challenge);
    expect(callback.status).toBe(302);
    expect(callback.location.startsWith('aiostreams://auth?')).toBe(true);

    const link = new URL(callback.location);
    const code = link.searchParams.get('code') ?? '';
    expect(code).toMatch(/^[0-9a-f]{64}$/);
    expect(link.searchParams.get('server')).toBe(origin);

    const exchange = await request('/api/v1/auth/app/exchange', {
      method: 'POST',
      body: JSON.stringify({ code, verifier }),
    });
    expect(exchange.status).toBe(200);
    expect(exchange.headers.get('cache-control')).toBe('no-store');
    expect(exchange.body.token).toBeTruthy();
    // Pins the mount: the unscoped /jellyfin also accepts this token, so only
    // an exact base proves the alias was resolved (and normalised to lowercase).
    expect(exchange.body.alias).toBe('testnoble');
    expect(exchange.body.base).toBe(`${origin}/jellyfin/u/testnoble`);

    // The token it handed out works where the response points the app.
    const me = await fetch(`${exchange.body.base}/Users/Me`, {
      headers: {
        Authorization: `MediaBrowser Token="${exchange.body.token}"`,
      },
    });
    expect(me.status).toBe(200);
  });

  it('redeems a code only once', async () => {
    const { verifier, challenge } = newVerifier();
    const callback = await appCallback(challenge);
    const code = new URL(callback.location).searchParams.get('code') ?? '';

    const first = await request('/api/v1/auth/app/exchange', {
      method: 'POST',
      body: JSON.stringify({ code, verifier }),
    });
    expect(first.status).toBe(200);

    const replay = await request('/api/v1/auth/app/exchange', {
      method: 'POST',
      body: JSON.stringify({ code, verifier }),
    });
    expect(replay.status).toBe(401);
    expect(replay.body.error).toBe('invalid_code');
  });

  it('refuses a wrong verifier and leaves the code for the rightful app', async () => {
    const { verifier, challenge } = newVerifier();
    const callback = await appCallback(challenge);
    const code = new URL(callback.location).searchParams.get('code') ?? '';

    const wrong = await request('/api/v1/auth/app/exchange', {
      method: 'POST',
      body: JSON.stringify({
        code,
        verifier: randomBytes(32).toString('base64url'),
      }),
    });
    expect(wrong.status).toBe(401);

    const right = await request('/api/v1/auth/app/exchange', {
      method: 'POST',
      body: JSON.stringify({ code, verifier }),
    });
    expect(right.status).toBe(200);
  });

  it('asks for both fields', async () => {
    const missing = await request('/api/v1/auth/app/exchange', {
      method: 'POST',
      body: JSON.stringify({ code: 'a'.repeat(64) }),
    });
    expect(missing.status).toBe(400);
    expect(missing.body.error).toBe('invalid_request');
  });

  it('refuses an app sign-in that brings no challenge', async () => {
    const start = await fetch(
      `${origin}/api/v1/auth/discord/start?next=${encodeURIComponent(
        '/jellyfin/u/stream/web/'
      )}&client=android`,
      { redirect: 'manual' }
    );
    // Not sent to Discord at all: the request fails back to the player page.
    expect(start.headers.get('location') ?? '').not.toContain(
      'discord.com/oauth2/authorize'
    );
  });

  it('leaves the browser sign-in on its fragment', async () => {
    const start = await fetch(
      `${origin}/api/v1/auth/discord/start?next=${encodeURIComponent(
        '/jellyfin/u/stream/web/'
      )}`,
      { redirect: 'manual' }
    );
    const cookies = (start.headers.getSetCookie?.() ?? [])
      .map((c) => c.split(';')[0])
      .join('; ');
    const authorize = start.headers.get('location') ?? '';
    const state = new URL(authorize, origin).searchParams.get('state') ?? '';
    const callback = await fetch(
      `${origin}/api/v1/auth/discord/callback?iss=https://discord.com&code=mock-code&state=${encodeURIComponent(
        state
      )}`,
      { redirect: 'manual', headers: cookies ? { Cookie: cookies } : {} }
    );
    const location = callback.headers.get('location') ?? '';
    expect(location).not.toContain('aiostreams://');
    expect(location).toContain('#discord-token=');
  });
});
