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

const MAILPIT_API = 'http://127.0.0.1:8025';

function startFixture() {
  const child = fork(
    fileURLToPath(
      new URL('../../../test/fixtures/self-pin.mjs', import.meta.url)
    ),
    ['--mail-picker'],
    {
      execArgv: ['--import', 'tsx'],
      silent: true,
      env: {
        ...process.env,
        // The dashboard identity the mail routes require.
        AIOSTREAMS_AUTH: 'admin:mail-test-password',
        // Mirror production: the admin list is explicit, so inherited
        // profiles never fall into the legacy everyone-is-admin fallback.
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
      throw new Error(`mail fixture exited before startup:\n${logs}`);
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
let adminCookie: string;
let fixtureUuid = '';
let fixturePassword = '';

async function request(
  path: string,
  init: RequestInit = {}
): Promise<{ status: number; body: any; setCookie: string[] }> {
  const response = await fetch(`${origin}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      // API callers get JSON 401/403 instead of the HTML login redirect.
      Accept: 'application/json',
      ...(init.headers ?? {}),
    },
  });
  const body = await response.json().catch(() => null);
  const setCookie = response.headers.getSetCookie?.() ?? [];
  return { status: response.status, body, setCookie };
}

/** Pull the most recent message from Mailpit and return its text + html. */
async function lastMailpitMessage(): Promise<{
  Subject: string;
  Text: string;
}> {
  const list = (await (
    await fetch(`${MAILPIT_API}/api/v1/messages?limit=1`)
  ).json()) as { messages: Array<{ ID: string }> };
  expect(list.messages.length).toBeGreaterThan(0);
  const id = list.messages[0].ID;
  const detail = (await (
    await fetch(`${MAILPIT_API}/api/v1/message/${id}`)
  ).json()) as { Subject: string; Text: string };
  return { Subject: detail.Subject, Text: detail.Text ?? '' };
}

function inviteLinkFrom(text: string): string {
  const match = text.match(/https?:\/\/\S+\/invite\/(\S+)/);
  expect(match, `no invite link in email:\n${text}`).toBeTruthy();
  return match![1].trim();
}

function resetLinkFrom(text: string): string {
  const match = text.match(/https?:\/\/\S+\/reset\/(\S+)/);
  expect(match, `no reset link in email:\n${text}`).toBeTruthy();
  return match![1].trim();
}

let inviteUsername: string;
let invitePassword: string;
let inviteUuid: string;

beforeAll(async () => {
  fixture = startFixture();
  const message = await fixture.ready;
  origin = message.origin;
  fixtureUuid = message.uuid;
  fixturePassword = message.password;
});

afterAll(async () => {
  await fixture.stop();
});

it('configures the SMTP relay and the inheritance source', async () => {
  const login = await request('/api/v1/auth/login', {
    method: 'POST',
    body: JSON.stringify({ username: 'admin', password: 'mail-test-password' }),
  });
  expect(login.status).toBe(200);
  const cookie = login.setCookie.find((c) =>
    c.startsWith('aiostreams.session=')
  );
  expect(cookie, 'no session cookie from login').toBeTruthy();
  adminCookie = cookie!.split(';')[0];

  const save = await request('/api/v1/dashboard/mail', {
    method: 'PUT',
    headers: { Cookie: adminCookie },
    body: JSON.stringify({
      enabled: true,
      host: '127.0.0.1',
      port: 1025,
      secure: false,
      username: '',
      password: 'smtp-secret',
      fromAddress: 'Venaryo <venaryo@test.local>',
      inviteTtlHours: 48,
      resetTtlHours: 6,
    }),
  });
  expect(save.status).toBe(200);

  const read = await request('/api/v1/dashboard/mail', {
    headers: { Cookie: adminCookie },
  });
  expect(read.status).toBe(200);
  expect(read.body.data.enabled).toBe(true);
  expect(read.body.data.hasPassword).toBe(true);
  // The password never comes back.
  expect(JSON.stringify(read.body)).not.toContain('smtp-secret');

  // Capture the inheritance snapshot from the fixture's own configuration.
  const configLogin = await request(`/api/v1/user/session`, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${Buffer.from(
        `${fixtureUuid}:${fixturePassword}`
      ).toString('base64')}`,
    },
    body: JSON.stringify({ remember: false }),
  });
  expect(configLogin.status).toBe(200);

  const snapshot = await request('/api/v1/dashboard/mail/inheritance', {
    method: 'PUT',
    headers: { Cookie: adminCookie },
    body: JSON.stringify({ uuid: fixtureUuid, password: fixturePassword }),
  });
  expect(snapshot.status).toBe(200);
  expect(snapshot.body.data.inheritFromUuid).toBe(fixtureUuid);
});

it('serves email entry pages only for single-segment token routes', async () => {
  for (const prefix of ['/invite', '/reset']) {
    for (const [suffix, status] of [
      ['/sample-token', 200],
      ['', 404],
      ['/a/b', 404],
    ] as const) {
      const page = await request(prefix + suffix, {
        headers: { Accept: 'text/html' },
      });
      expect(page.status).toBe(status);
    }
  }
});

it('sends an invite by email and the link carries the invited address', async () => {
  const sent = await request('/api/v1/dashboard/invites', {
    method: 'POST',
    headers: { Cookie: adminCookie },
    body: JSON.stringify({ email: 'guest@example.com' }),
  });
  expect(sent.status).toBe(201);

  const mail = await lastMailpitMessage();
  expect(mail.Subject).toContain('invite');
  const token = inviteLinkFrom(mail.Text);
  expect(token.length).toBeGreaterThan(20);

  const meta = await request(
    `/api/v1/user/invite/${encodeURIComponent(token)}`
  );
  expect(meta.status).toBe(200);
  expect(meta.body.data.email).toBe('guest@example.com');
});

it('accepts the invite with a username and password and inherits the sources', async () => {
  // Fetch the invite link again through a fresh invite? No — reuse the link
  // captured above by re-reading the last message.
  const mail = await lastMailpitMessage();
  const token = inviteLinkFrom(mail.Text);

  inviteUsername = `guest${Date.now().toString().slice(-6)}`;
  invitePassword = 'guest-pass-123';

  const accept = await request(
    `/api/v1/user/invite/${encodeURIComponent(token)}/accept`,
    {
      method: 'POST',
      body: JSON.stringify({
        username: ' ' + inviteUsername.toUpperCase() + ' ',
        password: invitePassword,
      }),
    }
  );
  expect(accept.status).toBe(201);
  inviteUuid = accept.body.data.uuid;
  expect(inviteUuid).toBeTruthy();

  // The public player starts on the source picker. Its profiles and
  // invited accounts are separate even when the password is correct.
  const info = await request('/jellyfin/u/stream/System/Info/Public');
  expect(info.body.aiostreams.features.linkedSignIn).toBe(1);
  const ownInfo = await request(
    `/jellyfin/u/${inviteUsername}/System/Info/Public`
  );
  expect(ownInfo.body.aiostreams.features.linkedSignIn).toBeUndefined();
  const direct = await request(
    `/jellyfin/u/${inviteUsername}/Users/AuthenticateByName`,
    {
      method: 'POST',
      body: JSON.stringify({ Username: inviteUsername, Pw: invitePassword }),
    }
  );
  expect(direct.status).toBe(200);
  expect(direct.body.User.Name).toBe(inviteUsername);
  const picker = await request('/jellyfin/u/stream/Users/AuthenticateByName', {
    method: 'POST',
    body: JSON.stringify({ Username: inviteUsername, Pw: invitePassword }),
  });
  expect(picker.status).toBe(401);
  expect(picker.body.Message).toBe('Invalid username or password');

  // The alias signs in like a user: username + password.
  const auth = await request('/jellyfin/Users/AuthenticateByName', {
    method: 'POST',
    body: JSON.stringify({ Username: inviteUsername, Pw: invitePassword }),
  });
  expect(auth.status).toBe(200);
  expect(auth.body.User.Name).toBe(inviteUsername);
  expect(auth.body.SessionInfo.UserName).toBe(inviteUsername);
  const me = await request('/jellyfin/Users/Me', {
    headers: { 'X-Emby-Token': auth.body.AccessToken },
  });
  expect(me.body.Name).toBe(inviteUsername);
  expect(me.body.aiostreams.canRecoverPassword).toBe(true);
  expect(me.body.aiostreams.canCopyStream).toBe(false);
  expect(me.body.aiostreams.managedVersions).toEqual({
    autoPlayFirst: false,
    preloadVersions: false,
  });
  expect(String(auth.body.User?.Id).replace(/-/g, '')).toBe(
    inviteUuid.replace(/-/g, '')
  );

  // The inherited configuration carries the same sources as the owner's.
  const own = await request(`/api/v1/user`, {
    headers: {
      Authorization: `Basic ${Buffer.from(
        `${inviteUuid}:${invitePassword}`
      ).toString('base64')}`,
    },
  });
  expect(own.status).toBe(200);
  const inherited = own.body.data.userData;

  const owner = await request(`/api/v1/user`, {
    headers: {
      Authorization: `Basic ${Buffer.from(
        `${fixtureUuid}:${fixturePassword}`
      ).toString('base64')}`,
    },
  });
  expect(owner.status).toBe(200);
  const ownerConfig = owner.body.data.userData;

  // Sources travel: presets, formatter and sort criteria match the owner's.
  expect(inherited.presets).toEqual(ownerConfig.presets);
  expect(inherited.formatter).toEqual(ownerConfig.formatter);
  expect(inherited.sortCriteria).toEqual(ownerConfig.sortCriteria);
  // Personal state does not travel: no sub-profiles with the owner's PINs.
  expect(inherited.profiles ?? []).toEqual([]);
});

it('denies the invited profile any administrative access', async () => {
  const attempt = await request('/api/v1/auth/login', {
    method: 'POST',
    body: JSON.stringify({
      username: inviteUsername,
      password: invitePassword,
    }),
  });
  // Dashboard login only accepts AIOSTREAMS_AUTH identities.
  if (attempt.status !== 401) {
    console.error('unexpected dashboard login body', attempt.body);
  }
  expect(attempt.status).toBe(401);

  const dashboard = await request('/api/v1/dashboard/users', {
    headers: {
      Authorization: `Basic ${Buffer.from(
        `${inviteUuid}:${invitePassword}`
      ).toString('base64')}`,
    },
  });
  expect(dashboard.status).toBe(401);
});

it('resets the password through the emailed link', async () => {
  const forgot = await request('/api/v1/user/forgot-password', {
    method: 'POST',
    body: JSON.stringify({ email: 'guest@example.com' }),
  });
  expect(forgot.status).toBe(200);
  expect(forgot.body.detail).toContain('If that email has an account');

  const mail = await lastMailpitMessage();
  expect(mail.Subject).toContain('Reset');
  const token = resetLinkFrom(mail.Text);

  const reset = await request('/api/v1/user/reset-password', {
    method: 'POST',
    body: JSON.stringify({ token, password: 'new-pass-456' }),
  });
  expect(reset.status).toBe(200);

  // The old password stops working; the new one signs in.
  const oldAuth = await request('/jellyfin/Users/AuthenticateByName', {
    method: 'POST',
    body: JSON.stringify({ Username: inviteUsername, Pw: 'guest-pass-123' }),
  });
  expect(oldAuth.status).toBe(401);
  const newAuth = await request('/jellyfin/Users/AuthenticateByName', {
    method: 'POST',
    body: JSON.stringify({ Username: inviteUsername, Pw: 'new-pass-456' }),
  });
  expect(newAuth.status).toBe(200);
  const me = await request('/jellyfin/Users/Me', {
    headers: { 'X-Emby-Token': newAuth.body.AccessToken },
  });
  expect(me.status).toBe(200);
  expect(me.body.Name).toBe(inviteUsername);

  // A reset token is single-use.
  const again = await request('/api/v1/user/reset-password', {
    method: 'POST',
    body: JSON.stringify({ token, password: 'reused-789' }),
  });
  expect(again.status).toBe(400);
});

it('answers generically (and restores the token) when the invited email already has an account', async () => {
  const sent = await request('/api/v1/dashboard/invites', {
    method: 'POST',
    headers: { Cookie: adminCookie },
    body: JSON.stringify({ email: 'guest@example.com' }),
  });
  expect(sent.status).toBe(201);

  const mail = await lastMailpitMessage();
  const token = inviteLinkFrom(mail.Text);
  const accepted = await request(
    `/api/v1/user/invite/${encodeURIComponent(token)}/accept`,
    {
      method: 'POST',
      body: JSON.stringify({
        username: 'another-viewer',
        password: 'whatever-9',
      }),
    }
  );
  // No registration state is disclosed: the answer is the same generic
  // invalid-token error every other rejected state produces.
  expect(accepted.status).toBe(400);
  expect(accepted.body.error.code).toBe('INVALID_TOKEN');

  // The token was restored: the invite is pending again on the dashboard.
  const invites = await request('/api/v1/dashboard/invites', {
    headers: { Cookie: adminCookie },
  });
  const restored = invites.body.data.invites.find(
    (i: { id: string }) => i.id === sent.body.data.id
  );
  expect(restored.status).toBe('pending');
});

it('answers generically with the token restored when the createUser email insert races', async () => {
  // Arm the fixture: findByEmail swallows the invited address once, so the
  // upfront guard passes and the race lands inside createUser's insert.
  const armed = new Promise((resolve) => {
    const handler = (value: any) => {
      if (value?.type === 'mail-race-armed') {
        fixture.child.off('message', handler);
        resolve(null);
      }
    };
    fixture.child.on('message', handler);
  });
  fixture.child.send({ type: 'arm-mail-race', email: 'race@example.com' });
  await armed;

  // A user with that email lands right before the accept's insert.
  const created = new Promise((resolve) => {
    const handler = (value: any) => {
      if (
        value?.type === 'user-created' ||
        value?.type === 'user-create-failed'
      ) {
        fixture.child.off('message', handler);
        resolve(value);
      }
    };
    fixture.child.on('message', handler);
  });
  fixture.child.send({
    type: 'create-user-with-email',
    email: 'race@example.com',
    password: 'pre-existing-1',
  });
  const createdMessage = (await created) as { type: string };
  expect(createdMessage.type).toBe('user-created');

  // Invite + accept: the guard is blinded, the insert hits the unique index.
  const sent = await request('/api/v1/dashboard/invites', {
    method: 'POST',
    headers: { Cookie: adminCookie },
    body: JSON.stringify({ email: 'race@example.com' }),
  });
  expect(sent.status).toBe(201);
  const mail = await lastMailpitMessage();
  const token = inviteLinkFrom(mail.Text);
  const accepted = await request(
    `/api/v1/user/invite/${encodeURIComponent(token)}/accept`,
    {
      method: 'POST',
      body: JSON.stringify({
        username: 'race-viewer',
        password: 'race-pass-1',
      }),
    }
  );
  expect(accepted.status).toBe(400);
  expect(accepted.body.error.code).toBe('INVALID_TOKEN');

  // The token was restored: pending again for a retry with another username.
  const invites = await request('/api/v1/dashboard/invites', {
    headers: { Cookie: adminCookie },
  });
  const restored = invites.body.data.invites.find(
    (i: { id: string }) => i.id === sent.body.data.id
  );
  expect(restored.status).toBe('pending');
  fixture.child.send('disarm-mail-race');
});

it('propagates source changes and password rotation to inherited profiles', async () => {
  // The inherited profile reads the owner's live configuration on every
  // request; changing the source must show up without a new invite.
  // (Runs after the reset test, so the invited profile's password is the
  // rotated one.)
  const invitedNow = 'new-pass-456';
  const before = await request('/api/v1/user', {
    headers: {
      Authorization: `Basic ${Buffer.from(
        `${inviteUuid}:${invitedNow}`
      ).toString('base64')}`,
    },
  });
  expect(before.status).toBe(200);
  const inheritedFormatter = before.body.data.userData.formatter?.id;
  expect(inheritedFormatter).toBeTruthy();

  // Owner's own configuration (no parentConfig): the source to edit.
  const ownerRead = await request('/api/v1/user', {
    headers: {
      Authorization: `Basic ${Buffer.from(
        `${fixtureUuid}:${fixturePassword}`
      ).toString('base64')}`,
    },
  });
  expect(ownerRead.status).toBe(200);
  const ownerConfig = ownerRead.body.data.userData;
  expect(ownerConfig.parentConfig).toBeFalsy();
  const nextFormatter = inheritedFormatter === 'gdrive' ? 'prism' : 'gdrive';
  const updated = {
    ...ownerConfig,
    formatter: { ...ownerConfig.formatter, id: nextFormatter },
  };
  const ownerUpdate = await request('/api/v1/user', {
    method: 'PUT',
    headers: {
      Authorization: `Basic ${Buffer.from(
        `${fixtureUuid}:${fixturePassword}`
      ).toString('base64')}`,
    },
    body: JSON.stringify({ config: updated }),
  });
  expect(ownerUpdate.status).toBe(200);

  const after = await request('/api/v1/user', {
    headers: {
      Authorization: `Basic ${Buffer.from(
        `${inviteUuid}:${invitedNow}`
      ).toString('base64')}`,
    },
  });
  expect(after.status).toBe(200);
  expect(after.body.data.userData.formatter?.id).toBe(nextFormatter);

  // Owner rotates the password: the embedded parentConfig password is
  // rotated too, so the inherited profile keeps resolving the live merge.
  const nextOwnerPassword = 'rotated-owner-pass-9';
  const rotate = await request('/api/v1/user/password', {
    method: 'POST',
    headers: {
      Authorization: `Basic ${Buffer.from(
        `${fixtureUuid}:${fixturePassword}`
      ).toString('base64')}`,
    },
    body: JSON.stringify({ newPassword: nextOwnerPassword }),
  });
  expect(rotate.status).toBe(200);

  const afterRotation = await request('/api/v1/user', {
    headers: {
      Authorization: `Basic ${Buffer.from(
        `${inviteUuid}:${invitedNow}`
      ).toString('base64')}`,
    },
  });
  expect(afterRotation.status).toBe(200);
  expect(afterRotation.body.data.userData.formatter?.id).toBe(nextFormatter);

  // Restore the owner password so later tests keep using the fixture value.
  const restore = await request('/api/v1/user/password', {
    method: 'POST',
    headers: {
      Authorization: `Basic ${Buffer.from(
        `${fixtureUuid}:${nextOwnerPassword}`
      ).toString('base64')}`,
    },
    body: JSON.stringify({ newPassword: fixturePassword }),
  });
  expect(restore.status).toBe(200);
});

it('never exposes the source password and accepts client writes without it', async () => {
  // The inherited profile's GET must not carry the source account's
  // password inside parentConfig.
  const read = await request('/api/v1/user', {
    headers: {
      Authorization: `Basic ${Buffer.from(
        `${inviteUuid}:${'new-pass-456'}`
      ).toString('base64')}`,
    },
  });
  expect(read.status).toBe(200);
  const parentConfig = read.body.data.userData.parentConfig;
  expect(parentConfig?.uuid).toBe(fixtureUuid);
  expect(
    parentConfig?.password,
    'parent password leaked in GET /user response'
  ).toBeFalsy();

  // A client write without the source password still merges live: the
  // server resolves the password itself.
  const userData = read.body.data.userData;
  const write = await request('/api/v1/user', {
    method: 'PUT',
    headers: {
      Authorization: `Basic ${Buffer.from(
        `${inviteUuid}:${'new-pass-456'}`
      ).toString('base64')}`,
    },
    body: JSON.stringify({
      config: {
        ...userData,
        parentConfig: {
          uuid: fixtureUuid,
          mergeStrategies: {},
        },
      },
    }),
  });
  expect(write.status).toBe(200);

  // And the stored config still carries a resolvable password: the owner's
  // live sources keep flowing after the write.
  const after = await request('/api/v1/user', {
    headers: {
      Authorization: `Basic ${Buffer.from(
        `${inviteUuid}:${'new-pass-456'}`
      ).toString('base64')}`,
    },
  });
  expect(after.status).toBe(200);
  expect(after.body.data.userData.parentConfig?.uuid).toBe(fixtureUuid);
  expect(after.body.data.userData.parentConfig?.password).toBeFalsy();
});

it('serves catalogs for an inherited profile without any client-held parent password', async () => {
  const read = await request('/api/v1/user', {
    headers: {
      Authorization: `Basic ${Buffer.from(
        `${inviteUuid}:${'new-pass-456'}`
      ).toString('base64')}`,
    },
  });
  expect(read.status).toBe(200);
  const userData = read.body.data.userData;
  userData.parentConfig = { uuid: fixtureUuid, mergeStrategies: {} };

  const catalogs = await request('/api/v1/catalogs', {
    method: 'POST',
    body: JSON.stringify({ userData }),
  });
  expect(catalogs.status).toBe(200);
  expect(JSON.stringify(catalogs.body)).not.toContain('password');
});

it('keeps TMDB working server-side while hiding the owner metadata keys from guests', async () => {
  const guestRead = await request('/api/v1/user', {
    headers: {
      Authorization: `Basic ${Buffer.from(
        `${inviteUuid}:${'new-pass-456'}`
      ).toString('base64')}`,
    },
  });
  expect(guestRead.status).toBe(200);
  const guest = guestRead.body.data.userData;
  // No metadata API key may reach the guest browser
  for (const key of [
    'tmdbApiKey',
    'tmdbAccessToken',
    'tvdbApiKey',
    'pmdbApiKey',
    'rpdbApiKey',
    'topPosterApiKey',
    'aioratingsApiKey',
    'openposterdbApiKey',
  ]) {
    expect(guest[key], `metadata key ${key} leaked to guest`).toBeFalsy();
  }
  // parentConfig still references the live source
  expect(guest.parentConfig?.uuid).toBe(fixtureUuid);
  expect(guest.parentConfig?.password).toBeFalsy();

  // The owner's own GET keeps metadata keys editable (upstream validates
  // them online, so no fake-key round-trip is exercised here).
});

it('keeps the legacy create-user route guarded by the new required email', async () => {
  const withoutEmail = await request('/api/v1/user', {
    method: 'POST',
    body: JSON.stringify({
      config: {
        presets: [],
        checkOwned: true,
        formatter: { id: 'gdrive' },
        sortCriteria: { global: [] },
      },
      password: 'whatever-1',
    }),
  });
  expect(withoutEmail.status).toBe(400);
  expect(withoutEmail.body.error.code).toBe('MISSING_REQUIRED_FIELDS');

  const withEmail = await request('/api/v1/user', {
    method: 'POST',
    body: JSON.stringify({
      config: {
        presets: [],
        checkOwned: true,
        formatter: { id: 'gdrive' },
        sortCriteria: { global: [] },
      },
      password: 'whatever-1',
      email: 'legacy-created@example.com',
    }),
  });
  expect(withEmail.status).toBe(201);
});
