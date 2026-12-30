import { fork } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';
import { expect, it } from 'vitest';

type Fixture = {
  origin: string;
  peerOrigin: string;
  uuid: string;
  password: string;
  current: string;
  sibling: string;
  ownerPin: string;
  apiKey: string;
};
type Login = { token: string; user: string; device: string; client?: string };
type Session = {
  Id: string;
  DeviceId: string;
  UserId: string;
  SupportsRemoteControl: boolean;
  PlayState?: { PositionTicks?: number };
};
type Frame = { MessageType: string; Data?: unknown };
const item = 'ab'.repeat(16);
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

it('discovers and controls only authorized account devices, with login-bound sockets and immediate revocation', async () => {
  const child = fork(
    fileURLToPath(
      new URL('../../../test/fixtures/self-pin.mjs', import.meta.url)
    ),
    ['--two-contexts', '--gateway-fixture', '--remote-devices'],
    { execArgv: ['--import', 'tsx'], silent: true }
  );
  child.stdout!.resume();
  child.stderr!.resume();
  const exited = once(child, 'exit');
  const sockets: WebSocket[] = [];
  try {
    const f = await Promise.race([
      once(child, 'message').then(([msg]) => msg as Fixture),
      exited.then(() => {
        throw new Error('Fixture exited before startup');
      }),
    ]);
    const send = (
      path: string,
      login: Login,
      body?: unknown,
      origin = f.origin
    ) =>
      fetch(origin + '/jellyfin' + path, {
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `MediaBrowser Client="${login.client ?? 'Fixture'}", Device="${login.device}", DeviceId="${login.device}", Version="1.0", Token="${login.token}"`,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    const signIn = async (
      name: string,
      password: string,
      device: string,
      client = 'Fixture'
    ): Promise<Login> => {
      const r = await send(
        '/Users/AuthenticateByName',
        { token: '', user: '', device, client },
        { Username: name, Pw: password }
      );
      expect(r.status).toBe(200);
      const result = (await r.json()) as {
        AccessToken: string;
        User: { Id: string };
      };
      return {
        token: result.AccessToken,
        user: result.User.Id,
        device,
        client,
      };
    };
    const connect = async (login: Login, device = login.device) => {
      const ws = new WebSocket(
        f.origin.replace('http', 'ws') +
          '/jellyfin/socket?' +
          new URLSearchParams({ ApiKey: login.token, deviceId: device })
      );
      sockets.push(ws);
      const frames: Frame[] = [];
      ws.on('message', (raw) => frames.push(JSON.parse(String(raw)) as Frame));
      await once(ws, 'open');
      return {
        ws,
        frames,
        plays: () => frames.filter((msg) => msg.MessageType === 'Play'),
      };
    };
    const register = async (login: Login) =>
      expect(
        (
          await send('/Sessions/Capabilities/Full', login, {
            PlayableMediaTypes: ['Video'],
            SupportsMediaControl: true,
            SupportedCommands: ['DisplayContent'],
          })
        ).status
      ).toBe(204);
    const list = async (
      login: Login,
      query = '?ControllableByUserId=' + login.user
    ): Promise<Session[]> => {
      const r = await send('/Sessions' + query, login);
      expect(r.status).toBe(200);
      expect(r.headers.get('cache-control')).toBe('private, no-store');
      return r.json() as Promise<Session[]>;
    };
    const play = (login: Login, id: string, itemId = item) =>
      send(
        `/Sessions/${id}/Playing?` +
          new URLSearchParams({ itemIds: itemId, playCommand: 'PlayNow' }),
        login,
        {}
      );
    const viewer = await signIn(
      f.uuid + '/Viewer',
      f.password + '/' + f.current,
      'viewer-phone'
    );
    const publicInfo = await fetch(f.origin + '/jellyfin/System/Info/Public');
    expect(publicInfo.status).toBe(200);
    expect(await publicInfo.json()).toMatchObject({
      aiostreams: { features: { viewerSessions: 1, scopedDeviceSessions: 1 } },
    });
    const signedInfo = await send('/System/Info', viewer);
    expect(signedInfo.status).toBe(200);
    expect(await signedInfo.json()).toMatchObject({
      aiostreams: { features: { viewerSessions: 1, scopedDeviceSessions: 1 } },
    });
    const laptop = await signIn(
      f.uuid + '/Viewer',
      f.password + '/' + f.current,
      'shared-device'
    );
    const sibling = await signIn(
      f.uuid + '/Sibling',
      f.password + '/' + f.sibling,
      'shared-device'
    );
    const owner = await signIn(
      f.uuid + '/Fixture owner',
      f.password + '/' + f.ownerPin,
      'owner-desktop'
    );

    const linkedMessage = once(child, 'message');
    child.send({ type: 'create-linked-viewer', name: 'remote-linked-viewer' });
    const [linked] = (await linkedMessage) as [
      { type: string; uuid: string; password: string },
    ];
    expect(linked.type).toBe('linked-created');
    const inherited = await signIn(linked.uuid, linked.password, 'linked-tv');
    const [phoneWs, laptopWs, siblingWs, inheritedWs, ownerWs] =
      await Promise.all(
        [viewer, laptop, sibling, inherited, owner].map((login) =>
          connect(login)
        )
      );
    await Promise.all(
      [viewer, laptop, sibling, inherited, owner].map(register)
    );
    const own = await list(viewer);
    expect(own.map((s) => s.DeviceId).sort()).toEqual([
      'shared-device',
      'viewer-phone',
    ]);
    expect(
      own.every((s) => s.UserId === viewer.user && s.SupportsRemoteControl)
    ).toBe(true);
    const target = own.find((s) => s.DeviceId === laptop.device)!;
    const siblingTarget = (await list(sibling))[0]!;
    const linkedTarget = (await list(inherited))[0]!;
    expect(target.Id).not.toBe(siblingTarget.Id);
    expect(await list(viewer, '?ControllableByUserId=' + sibling.user)).toEqual(
      []
    );
    expect(
      await list(owner, '?ControllableByUserId=' + inherited.user)
    ).toEqual([]);
    expect((await list(owner)).map((s) => s.UserId).sort()).toEqual(
      [owner.user, viewer.user, viewer.user, sibling.user].sort()
    );
    expect((await play(viewer, target.Id)).status).toBe(204);
    await expect
      .poll(() => laptopWs.plays(), { timeout: 3000 })
      .toHaveLength(1);
    expect(laptopWs.plays()[0].Data).toMatchObject({
      ItemIds: [item],
      ControllingUserId: viewer.user,
    });
    for (const ws of [phoneWs, siblingWs, inheritedWs, ownerWs])
      expect(ws.plays()).toEqual([]);
    for (const id of [
      siblingTarget.Id,
      linkedTarget.Id,
      'invalid',
      '01'.repeat(16),
    ]) {
      expect((await play(viewer, id)).status).toBe(404);
    }
    expect((await play(owner, linkedTarget.Id)).status).toBe(404);
    expect((await play(viewer, target.Id, 'invalid')).status).toBe(400);
    expect((await play(owner, siblingTarget.Id)).status).toBe(204);
    await expect
      .poll(() => siblingWs.plays(), { timeout: 3000 })
      .toHaveLength(1);

    // Two local profiles can share watch history and use the same physical
    // DeviceId. The activity must belong to the profile that sent it.
    const seeded = once(child, 'message');
    child.send({
      type: 'seed-remote-watch',
      profile: 'sibling',
      deviceId: sibling.device,
      positionMs: 45000,
    });
    expect((await seeded)[0]).toBe('remote-watch-seeded');
    expect(
      (await list(viewer, '?ActiveWithinSeconds=960')).every(
        (s) => s.UserId === viewer.user
      )
    ).toBe(true);
    expect(
      (await list(viewer)).find((s) => s.DeviceId === laptop.device)?.PlayState
        ?.PositionTicks
    ).toBeUndefined();
    expect(
      (await list(sibling)).find((s) => s.DeviceId === sibling.device)
        ?.PlayState?.PositionTicks
    ).toBe(450000000);

    // A spoofed socket must not receive another login's commands. A new
    // valid login on the same physical device replaces its prior registration.
    const spoof = await connect(viewer, laptop.device);
    await register({ ...viewer, device: laptop.device });
    expect((await play(viewer, target.Id)).status).toBe(204);
    await expect
      .poll(() => laptopWs.plays(), { timeout: 3000 })
      .toHaveLength(2);
    expect(spoof.plays()).toEqual([]);
    const replacement = await signIn(
      f.uuid + '/Viewer',
      f.password + '/' + f.current,
      laptop.device
    );
    const replacementWs = await connect(replacement);
    await register(replacement);
    const replaced = (await list(viewer)).find(
      (s) => s.DeviceId === laptop.device
    )!;
    expect((await play(viewer, replaced.Id)).status).toBe(204);
    await expect
      .poll(() => replacementWs.plays(), { timeout: 3000 })
      .toHaveLength(1);
    expect(laptopWs.plays()).toHaveLength(2);
    expect((await send('/Sessions/Logout', laptop, {})).status).toBe(204);
    expect((await play(viewer, replaced.Id)).status).toBe(204);
    await expect
      .poll(() => replacementWs.plays(), { timeout: 3000 })
      .toHaveLength(2);

    replacementWs.ws.close();
    await once(replacementWs.ws, 'close');
    await expect
      .poll(
        async () => (await list(viewer)).some((s) => s.Id === replaced.Id),
        { timeout: 3000 }
      )
      .toBe(false);
    expect((await play(viewer, replaced.Id)).status).toBe(404);
    const reconnected = await connect(replacement);
    await register(replacement);
    expect((await play(viewer, replaced.Id)).status).toBe(204);
    await expect
      .poll(() => reconnected.plays(), { timeout: 3000 })
      .toHaveLength(1);

    const logins = (await (await send('/Venaryo/Sessions', viewer)).json()) as {
      sessions: { id: string; device: string; current: boolean }[];
    };
    const revoke = logins.sessions.find(
      (s) => s.device === laptop.device && !s.current
    )!;
    expect(
      (
        await send(
          '/Venaryo/Sessions/Revoke',
          viewer,
          { id: revoke.id },
          f.peerOrigin
        )
      ).status
    ).toBe(200);
    expect((await play(viewer, replaced.Id)).status).toBe(404);
    expect((await list(viewer)).some((s) => s.Id === replaced.Id)).toBe(false);
    expect((await send('/Users/Me', replacement)).status).toBe(401);
    await delay(150);
    expect(reconnected.plays()).toHaveLength(1);
    expect(siblingWs.plays()).toHaveLength(1);
    expect(inheritedWs.plays()).toHaveLength(0);

    // Discord's browser handoff creates a login before the client can identify
    // its device. The first real device can register without changing OAuth.
    const handoff = await signIn(
      f.uuid + '/Viewer',
      f.password + '/' + f.current,
      'unknown'
    );
    const app = { ...handoff, device: 'handoff-tv' };
    await register(app);
    // Standard Jellyfin clients may identify the socket in their auth header
    // rather than with a deviceId query parameter.
    const ws = new WebSocket(
      f.origin.replace('http', 'ws') +
        '/jellyfin/socket?' +
        new URLSearchParams({ ApiKey: app.token }),
      { headers: { Authorization: 'MediaBrowser DeviceId="handoff-tv"' } }
    );
    sockets.push(ws);
    const received: Frame[] = [];
    ws.on('message', (raw) => received.push(JSON.parse(String(raw)) as Frame));
    await once(ws, 'open');
    const handoffTarget = (await list(viewer)).find(
      (s) => s.DeviceId === app.device
    )!;
    expect(handoffTarget).toBeDefined();
    expect((await play(viewer, handoffTarget.Id)).status).toBe(204);
    await expect
      .poll(() => received.filter((msg) => msg.MessageType === 'Play'), {
        timeout: 3000,
      })
      .toHaveLength(1);

    // Under the old concatenated ID both (FixtureA, B) and (Fixture, AB)
    // produced "FixtureAB" for the same user, replacing the first socket.
    const a = await signIn(
      f.uuid + '/Viewer',
      f.password + '/' + f.current,
      'B',
      'FixtureA'
    );
    const b = await signIn(
      f.uuid + '/Viewer',
      f.password + '/' + f.current,
      'AB',
      'Fixture'
    );
    const aWs = await connect(a);
    const bWs = await connect(b);
    await register(a);
    await register(b);
    const choices = await list(viewer);
    const first = choices.find((s) => s.DeviceId === 'B');
    const second = choices.find((s) => s.DeviceId === 'AB');
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    expect(first!.Id).toMatch(/^[a-f0-9]{32}$/);
    expect(second!.Id).toMatch(/^[a-f0-9]{32}$/);
    expect(first!.Id).not.toBe(second!.Id);
    const legacy = createHash('md5')
      .update('FixtureAB' + viewer.user)
      .digest('hex');
    expect(first!.Id).not.toBe(legacy);
    expect(second!.Id).not.toBe(legacy);
    expect((await play(viewer, legacy)).status).toBe(404);
    expect((await play(viewer, first!.Id)).status).toBe(204);
    await expect.poll(() => aWs.plays(), { timeout: 3000 }).toHaveLength(1);
    expect(bWs.plays()).toHaveLength(0);
    expect((await play(viewer, second!.Id)).status).toBe(204);
    await expect.poll(() => bWs.plays(), { timeout: 3000 }).toHaveLength(1);
    expect(aWs.plays()).toHaveLength(1);
  } finally {
    for (const socket of sockets) socket.terminate();
    if (child.connected) child.send('stop');
    await exited;
  }
}, 90000);
