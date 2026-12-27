import { fork } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import {
  afterEach,
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest';

type Fixture = {
  origin: string;
  uuid: string;
  password: string;
  apiKey: string;
  ownerPin: string;
};

const DISCORD_USER = {
  id: '987654321098765432',
  username: 'TestNoble',
  avatar: 'aabbccdd'.repeat(4),
  email: 'noble@example.com',
  verified: true,
};

type GateState = {
  memberStatus?: number;
  member?: unknown;
  user?: unknown;
};

let gateState: GateState = {};

const discordMock: Server = createServer((req, res) => {
  const url = req.url ?? '';
  const reply = (status: number, body: unknown) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  if (url.includes('/oauth2/token')) {
    return reply(200, {
      access_token: 'mock-token',
      refresh_token: 'mock-refresh',
      expires_in: 60,
    });
  }
  if (url.includes('/users/@me/guilds/')) {
    if (gateState.memberStatus) {
      return reply(gateState.memberStatus, { message: 'unknown member' });
    }
    return reply(200, gateState.member);
  }
  if (url.includes('/users/@me')) {
    return reply(200, gateState.user);
  }
  return reply(404, { message: 'not found' });
});

let discordOrigin = '';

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
        AIOSTREAMS_AUTH: 'admin:discord-gate-password',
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
  // Expose the child log for failing tests (process.env.VITEST_DEBUG or always).
  (globalThis as { __gateLogs?: string }).__gateLogs = logs;
  const exit = once(child, 'exit');
  const ready = Promise.race([
    once(child, 'message').then(([value]) => value as Fixture),
    exit.then(() => {
      throw new Error(`gate fixture exited:\n${logs}`);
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
let origin: string;
let sourceKey = '';
let adminCookie = '';

async function request(
  path: string,
  init: RequestInit = {}
): Promise<{ status: number; body: any; setCookie: string[] }> {
  const response = await fetch(`${origin}${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init.headers ?? {}) },
  });
  const body = await response.json().catch(() => null);
  return {
    status: response.status,
    body,
    setCookie: response.headers.getSetCookie?.() ?? [],
  };
}

/** Runs start then the callback, replaying the state cookie like a browser. */
async function discordCallback(next = '/jellyfin/u/stream/web/'): Promise<{
  status: number;
  location: string;
}> {
  const start = await fetch(
    `${origin}/api/v1/auth/discord/start?next=${encodeURIComponent(next)}`,
    {
      redirect: 'manual',
    }
  );
  const cookies = (start.headers.getSetCookie?.() ?? [])
    .map((c) => c.split(';')[0])
    .join('; ');
  const authorize = start.headers.get('location') ?? '';
  const state = new URL(authorize, origin).searchParams.get('state') ?? '';
  const callback = await fetch(
    `${origin}/api/v1/auth/discord/callback?iss=https://discord.com&code=mock-code&state=${encodeURIComponent(state)}`,
    { redirect: 'manual', headers: cookies ? { Cookie: cookies } : {} }
  );
  return {
    status: callback.status,
    location: callback.headers.get('location') ?? '',
  };
}

beforeAll(async () => {
  discordMock.listen(0);
  await once(discordMock, 'listening');
  const address = discordMock.address();
  if (typeof address !== 'object' || !address) {
    throw new Error('mock Discord did not bind');
  }
  discordOrigin = `http://127.0.0.1:${address.port}`;

  fixture = startFixture(discordOrigin);
  const message = await fixture.ready;
  origin = message.origin;
  const ownerLogin = await request('/jellyfin/Users/AuthenticateByName', {
    method: 'POST',
    body: JSON.stringify({
      Username: message.uuid,
      Pw: message.password + '/' + message.ownerPin,
    }),
  });
  expect(ownerLogin.status).toBe(200);
  expect(ownerLogin.body.User.Name).toBe('Fixture owner');
  expect(ownerLogin.body.User.aiostreams.managedVersions).toBeUndefined();
  sourceKey = ownerLogin.body.AccessToken;
  const login = await request('/api/v1/auth/login', {
    method: 'POST',
    body: JSON.stringify({
      username: 'admin',
      password: 'discord-gate-password',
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

  // Point the inheritance source at the fixture's own configuration, the
  // same way mail invites resolve their parent.
  const configLogin = await request(`/api/v1/user/session`, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${Buffer.from(
        `${message.uuid}:${message.password}`
      ).toString('base64')}`,
    },
    body: JSON.stringify({ remember: false }),
  });
  expect(configLogin.status).toBe(200);
  const snapshot = await request('/api/v1/dashboard/mail/inheritance', {
    method: 'PUT',
    headers: { Cookie: adminCookie },
    body: JSON.stringify({ uuid: message.uuid, password: message.password }),
  });
  expect(snapshot.status).toBe(200);
  expect(snapshot.body.data.inheritFromUuid).toBe(message.uuid);
});

afterAll(async () => {
  await fixture.stop();
  discordMock.close();
});

/** Asks the fixture's server process for its linked-Discord profile count. */
async function discordProfileCount(): Promise<number> {
  const reply = new Promise<number>((resolve) => {
    fixture.child.once('message', (value: unknown) => {
      const record = value as { type?: string; count?: number };
      if (record?.type === 'discord-user-count') resolve(record.count ?? 0);
    });
  });
  fixture.child.send({ type: 'count-discord-users' });
  return await reply;
}

describe('Discord callback gates (mocked Discord API)', () => {
  beforeEach(() => {
    gateState = { member: passingMember(), user: DISCORD_USER };
  });

  it('creates an inherited login-only profile for a passing member', async () => {
    const result = await discordCallback();
    if (result.location.includes('discord-error')) {
      throw new Error(
        `gate failed:\n${(fixture.logs() || '')
          .split('\n')
          .filter((l) => l.toLowerCase().includes('discord'))
          .slice(-6)
          .join('\n')}`
      );
    }
    // Success lands on the player with the token in the fragment.
    expect(result.status).toBe(302);
    expect(result.location).toContain('#discord-token=');
    const landing = new URL(result.location, origin);
    // A token is refused anywhere but its own mount, so the player is that one.
    expect(landing.pathname).toBe('/jellyfin/u/testnoble/web/index.html');
    expect(landing.search).toBe('');
    expect(new URLSearchParams(landing.hash.slice(1)).get('from')).toBe(
      'stream'
    );
    const token = new URLSearchParams(landing.hash.slice(1)).get(
      'discord-token'
    );
    expect(token).toBeTruthy();
    const headers = { 'X-Emby-Token': token! };
    const base = landing.pathname.replace('/web/index.html', '');
    const me = await request(base + '/Users/Me', { headers });
    expect(me.status).toBe(200);
    expect(me.body.Id).toBeTruthy();
    expect(me.body.Name).toBe(DISCORD_USER.username);
    expect(me.body.aiostreams.canCopyStream).toBe(false);
    const controls = '/api/v1/dashboard/viewer-controls';
    const admin = { Cookie: adminCookie, Accept: 'application/json' };
    expect(
      (
        await request(controls, {
          headers: { ...headers, Accept: 'application/json' },
        })
      ).status
    ).not.toBe(200);
    const settings = await request(controls, { headers: admin });
    expect(settings.status).toBe(200);
    const owner = { 'X-Emby-Token': sourceKey };
    expect(
      (await request('/jellyfin/Users/Me', { headers: owner })).body.aiostreams
        .canCopyStream
    ).toBe(true);
    const set = (body: unknown) =>
      request(controls, {
        method: 'PUT',
        headers: admin,
        body: JSON.stringify(body),
      });
    expect(
      (
        await set({
          action: 'block',
          uuid: settings.body.data.source,
          value: true,
        })
      ).status
    ).toBe(400);
    expect(settings.body.data.limit).toBe(50);
    expect(settings.body.data.profiles.map((p: any) => p.id)).toContain(
      'viewer'
    );
    const profile = {
      action: 'block',
      uuid: settings.body.data.source,
      profile: 'viewer',
    };
    expect((await set({ ...profile, value: true })).status).toBe(204);
    expect(
      (await request(controls, { headers: admin })).body.data.blocked
    ).toContain(profile.uuid + ':viewer');
    expect((await set({ ...profile, value: false })).status).toBe(204);
    const accounts = await request('/api/v1/dashboard/users', {
      headers: admin,
    });
    const target = accounts.body.data.items.find(
      (i: any) => i.displayName === DISCORD_USER.username
    );
    expect(target).toBeTruthy();
    const block = { action: 'block', uuid: target.uuid };
    expect((await set({ ...block, value: true })).status).toBe(204);
    expect((await request(base + '/Users/Me', { headers })).status).toBe(403);
    expect(
      (await request(base + '/Venaryo/Access', { headers })).body.reason
    ).toBe('blocked');
    expect((await discordCallback()).location).toContain(
      '#discord-error=blocked'
    );
    expect((await set({ ...block, value: false })).status).toBe(204);
    expect((await request(base + '/Users/Me', { headers })).status).toBe(200);
    expect((await set({ action: 'maintenance', value: true })).status).toBe(
      204
    );
    try {
      expect((await request(base + '/Users/Me', { headers })).status).toBe(403);
      expect(
        (await request('/jellyfin/Users/Me', { headers: owner })).status
      ).toBe(200);
      expect((await request('/forgot-password')).status).toBe(503);
      expect(
        (await request('/api/v1/viewer-status', { headers: admin })).body
          .maintenance
      ).toBe(false);
    } finally {
      expect((await set({ action: 'maintenance', value: false })).status).toBe(
        204
      );
    }
    expect(
      (
        await set({
          action: 'alerts',
          value: true,
          url: 'https://example.com/test',
        })
      ).status
    ).toBe(400);
    const alert = { action: 'alerts', value: false };
    const hook =
      'https://discord.com/api/webhooks/123456789012345678/' + 'x'.repeat(60);
    const second = hook.replace('678/', '679/');
    expect((await set({ ...alert, url: hook })).status).toBe(204);
    for (const url of [second, second]) {
      expect((await set({ ...alert, url, append: true })).status).toBe(204);
    }
    const readHooks = async () =>
      (await request(controls, { headers: admin })).body.data;
    expect((await readHooks()).episodes).toMatchObject({
      minutes: 5,
      workers: 3,
    });
    const interval = (minutes: number) => set({ action: 'episodes', minutes });
    for (const invalid of [-1, 1.5, 1441])
      expect((await interval(invalid)).status).toBe(400);
    expect((await interval(0)).status).toBe(204);
    expect((await readHooks()).episodes).toMatchObject({
      minutes: 0,
      next: null,
    });
    expect((await interval(5)).status).toBe(204);
    expect((await readHooks()).episodes.minutes).toBe(5);
    const saved = await readHooks();
    expect(saved.destinations).toHaveLength(2);
    expect(JSON.stringify(saved)).not.toContain('x'.repeat(60));
    expect(
      (await set({ ...alert, removeId: saved.destinations[0] })).status
    ).toBe(204);
    expect((await readHooks()).destinations).toEqual([saved.destinations[1]]);
    expect((await set({ ...alert, remove: true })).status).toBe(204);
    expect((await readHooks()).configured).toBe(false);
    for (const path of ['/Users', '/AIOStreams/Users']) {
      const list = await request(base + path, { headers });
      expect(list.status).toBe(200);
      const entry = list.body[0];
      expect((entry.user ?? entry).Name).toBe(DISCORD_USER.username);
    }
    const views = await request(base + '/Users/' + me.body.Id + '/Views', {
      headers,
    });
    expect(views.status).toBe(200);
    expect(
      (await request('/jellyfin/u/stream/Users/Me', { headers })).status
    ).toBe(401);
  });

  it('inherits only the two version flags and ignores guest overrides', async () => {
    const path =
      '/jellyfin/DisplayPreferences/aiostreams-web?client=aiostreams-web';
    const owner = { 'X-Emby-Token': sourceKey };
    const save = async (
      headers: typeof owner,
      CustomPrefs: Record<string, string>,
      url = path
    ) => {
      const response = await request(url, {
        method: 'POST',
        headers,
        body: JSON.stringify({ CustomPrefs: { saved: '1', ...CustomPrefs } }),
      });
      expect(response.status).toBe(204);
    };
    const defaults = (await request('/jellyfin/Users', { headers: owner }))
      .body[0].aiostreams.everyone;
    await save(
      owner,
      { autoPlayFirst: '1', preloadVersions: '1' },
      path + '&userId=' + defaults
    );
    await save(owner, { preloadVersions: '~', privateKey: 'owner' });
    const result = await discordCallback();
    const token = new URLSearchParams(
      new URL(result.location, origin).hash.slice(1)
    ).get('discord-token')!;
    const headers = { 'X-Emby-Token': token };
    const me = async () =>
      (await request('/jellyfin/Users/Me', { headers })).body;
    expect((await me()).aiostreams.managedVersions).toEqual({
      autoPlayFirst: true,
      preloadVersions: false,
    });
    await save(headers, {
      autoPlayFirst: '0',
      preloadVersions: '1',
      chapterSkips: '0',
    });
    const prefs = (await request(path, { headers })).body.CustomPrefs;
    expect(prefs).toMatchObject({
      autoPlayFirst: '1',
      preloadVersions: '0',
      chapterSkips: '0',
    });
    expect(prefs.privateKey).toBeUndefined();
    await save(owner, { autoPlayFirst: '~', preloadVersions: '1' });
    expect((await me()).aiostreams.managedVersions).toEqual({
      autoPlayFirst: false,
      preloadVersions: true,
    });
    expect((await request(path, { headers })).body.CustomPrefs).toMatchObject({
      autoPlayFirst: '0',
      preloadVersions: '1',
      chapterSkips: '0',
    });
    expect(
      (await request(path, { headers: owner })).body.CustomPrefs.autoPlayFirst
    ).toBe('~');
  });

  it('keeps avatar overrides across Discord logins and suspends active sessions on role loss', async () => {
    const result = await discordCallback();
    const token = new URLSearchParams(
      new URL(result.location, origin).hash.slice(1)
    ).get('discord-token')!;
    const headers = { 'X-Emby-Token': token };
    const users = async () =>
      await request('/jellyfin/AIOStreams/Users', { headers });
    const avatar = async () => (await users()).body[0].avatar;
    const discord = await avatar();
    expect(discord).toBe(
      `https://cdn.discordapp.com/avatars/${DISCORD_USER.id}/${DISCORD_USER.avatar}.png?size=256`
    );
    const save = async (image: string | null) =>
      request('/jellyfin/AIOStreams/Avatar', {
        method: 'POST',
        headers,
        body: JSON.stringify({ image }),
      });
    expect((await save('https://example.invalid/a')).status).toBe(400);
    const image =
      'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAAAAAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/2wBDAQMDAwQDBAgEBAgQCwkLEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBD/wAARCADAAMADAREAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAj/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFgEBAQEAAAAAAAAAAAAAAAAAAAcJ/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAwDAQACEQMRAD8AnRDGqYAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD//Z';
    expect((await save(image)).status).toBe(204);
    await discordCallback();
    expect(await avatar()).toBe(image);
    expect((await save(null)).status).toBe(204);
    expect(await avatar()).toBe(discord);
    async function poll() {
      const done = once(fixture.child, 'message');
      fixture.child.send({ type: 'check-memberships' });
      expect((await done)[0]).toBe('checked');
    }
    gateState.member = { ...passingMember(), roles: [] };
    await poll();
    expect((await users()).status).toBe(403);
    expect(
      (await request('/jellyfin/Venaryo/Access', { headers })).body.reason
    ).toBe('role');
    gateState.member = passingMember();
    await poll();
    expect((await users()).status).toBe(200);
  });

  it('refuses a user who is not in the guild (404 member)', async () => {
    gateState.memberStatus = 404;
    const result = await discordCallback();
    expect(result.status).toBe(302);
    expect(result.location).toBe(
      '/jellyfin/u/stream/web/#discord-error=membership'
    );
  });

  it('refuses a member still pending membership', async () => {
    gateState.member = { ...passingMember(), pending: true };
    const result = await discordCallback();
    expect(result.status).toBe(302);
    expect(result.location).toBe(
      '/jellyfin/u/stream/web/#discord-error=pending'
    );
  });

  it('refuses a member without any allowed role', async () => {
    gateState.member = { ...passingMember(), roles: ['999999999999999999'] };
    const result = await discordCallback();
    expect(result.status).toBe(302);
    expect(result.location).toBe('/jellyfin/u/stream/web/#discord-error=role');
  });

  it('refuses an unverified email', async () => {
    gateState.user = { ...DISCORD_USER, verified: false };
    const result = await discordCallback();
    expect(result.status).toBe(302);
    expect(result.location).toBe('/jellyfin/u/stream/web/#discord-error=email');
  });

  it('distinguishes service outages from missing membership', async () => {
    gateState.memberStatus = 503;
    const result = await discordCallback();
    expect(result.location).toBe(
      '/jellyfin/u/stream/web/#discord-error=unavailable'
    );
  });

  it('does not send tokens or return hints to arbitrary next paths', async () => {
    const result = await discordCallback('/dashboard/?next=untrusted');
    const url = new URL(result.location, origin);
    expect(url.origin).toBe(origin);
    expect(url.pathname).toBe('/jellyfin/u/testnoble/web/index.html');
    expect(url.search).toBe('');
    expect(new URLSearchParams(url.hash.slice(1)).has('from')).toBe(false);
  });

  it('is idempotent per Discord account: a second sign-in reuses the profile', async () => {
    const beforeFirst = await discordProfileCount();
    const first = await discordCallback();
    expect(first.location).toContain('#discord-token=');
    const afterFirst = await discordProfileCount();
    const second = await discordCallback();
    expect(second.location).toContain('#discord-token=');
    expect(second.location).not.toContain('#discord-error');
    // One profile per Discord account: however many profiles existed before,
    // neither sign-in may add a second row for the same account. The first
    // sign-in may create the account's single profile (beforeFirst+1) or
    // reuse one left by an earlier test in this shared fixture; the second
    // sign-in must add nothing.
    expect(afterFirst).toBeGreaterThanOrEqual(beforeFirst);
    expect(afterFirst).toBeLessThanOrEqual(beforeFirst + 1);
    expect(await discordProfileCount()).toBe(afterFirst);
  });

  it('requires fresh Discord authorization on old devices without deleting accounts', async () => {
    const user = {
      ...DISCORD_USER,
      id: '123456789098765432',
      username: 'legacyviewer',
      email: 'legacy@example.test',
    };
    const created = once(fixture.child, 'message');
    fixture.child.send({
      type: 'create-linked-viewer',
      name: user.username,
      email: user.email,
      discord: user,
    });
    const [account] = await created;
    const old = await request('/jellyfin/Users/AuthenticateByName', {
      method: 'POST',
      body: JSON.stringify({ Username: user.username, Pw: account.password }),
    });
    expect(old.status).toBe(200);
    const headers = { 'X-Emby-Token': old.body.AccessToken };
    const done = once(fixture.child, 'message');
    fixture.child.send({ type: 'check-memberships' });
    await done;
    const me = () => request('/jellyfin/Users/Me', { headers });
    expect((await me()).status).toBe(401);
    gateState.user = user;
    const result = await discordCallback();
    const token = new URLSearchParams(
      new URL(result.location, origin).hash.slice(1)
    ).get('discord-token')!;
    expect(token).toBeTruthy();
    const fresh = await request('/jellyfin/Users/Me', {
      headers: { 'X-Emby-Token': token },
    });
    expect(fresh.body.Id).toBe(old.body.User.Id);
    expect((await me()).status).toBe(401);
  });
});
