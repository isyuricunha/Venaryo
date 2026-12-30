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
          Authorization: `MediaBrowser Client="${login.client ?? 'Fixture'}", Device="${encodeURIComponent(login.device)}", DeviceId="${encodeURIComponent(login.device)}", Version="1.0", Token="${login.token}"`,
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
    const scoped = async (
      login: Login,
      query = '?ControllableByUserId=' + login.user
    ): Promise<Session[]> => {
      const r = await send('/Venaryo/DeviceSessions' + query, login);
      expect(r.status).toBe(200);
      expect(r.headers.get('cache-control')).toBe('private, no-store');
      const body = (await r.json()) as { version: number; sessions: Session[] };
      expect(body.version).toBe(1);
      expect(Array.isArray(body.sessions)).toBe(true);
      return body.sessions;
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
    const anonymousProof = await fetch(
      f.origin + '/jellyfin/Venaryo/DeviceSessions'
    );
    expect(anonymousProof.status).toBe(401);
    // The scoped proof and the result come from the same authenticated route.
    // A stale feature flag after rollback cannot turn a legacy array into proof.
    expect((await scoped(viewer)).map((r) => r.Id).sort()).toEqual(
      own.map((r) => r.Id).sort()
    );
    expect(
      await scoped(viewer, '?ControllableByUserId=' + sibling.user)
    ).toEqual([]);
    expect(
      await scoped(owner, '?ControllableByUserId=' + inherited.user)
    ).toEqual([]);
    expect((await scoped(inherited)).map((r) => r.UserId)).toEqual([
      inherited.user,
    ]);
    expect((await scoped(owner)).map((r) => r.UserId).sort()).toEqual(
      [owner.user, viewer.user, viewer.user, sibling.user].sort()
    );
    expect(
      await scoped(
        viewer,
        '?ControllableByUserId=' + viewer.user + '&DeviceId=SHARED-DEVICE'
      )
    ).toMatchObject([{ UserId: viewer.user, DeviceId: laptop.device }]);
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

    const scopedActivity = await scoped(viewer, '?ActiveWithinSeconds=960');
    expect(scopedActivity.every((r) => r.UserId === viewer.user)).toBe(true);
    expect(
      scopedActivity.find((r) => r.DeviceId === laptop.device)?.PlayState
        ?.PositionTicks
    ).toBeUndefined();
    expect(
      (await scoped(sibling)).find((r) => r.DeviceId === sibling.device)
        ?.PlayState?.PositionTicks
    ).toBe(450000000);
    expect(
      (await scoped(owner, '?ActiveWithinSeconds=960')).some(
        (r) =>
          r.UserId === sibling.user && r.PlayState?.PositionTicks === 450000000
      )
    ).toBe(true);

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

    const fixtureCommand = async (command: Record<string, unknown>) => {
      const response = once(child, 'message');
      child.send(command);
      return (await response)[0];
    };
    const seed = async (
      deviceId: string,
      positionMs: number,
      legacy = false,
      client = 'Fixture'
    ) =>
      expect(
        await fixtureCommand({
          type: 'seed-remote-watch',
          profile: 'viewer',
          deviceId,
          positionMs,
          legacy,
          client,
        })
      ).toBe('remote-watch-seeded');

    // A change in casing must not duplicate the physical device. Adopt the
    // freshest legacy state and do not close a different signed-in profile.
    const caseDevice = await signIn(
      f.uuid + '/Viewer',
      f.password + '/' + f.current,
      'ABC'
    );
    const caseWs = await connect(caseDevice);
    await register(caseDevice);
    await seed('ABC', 11000, true);
    await delay(5);
    await seed('abc', 22000, true);
    const ownCase = (await list(viewer, '?ActiveWithinSeconds=960')).filter(
      (r) => r.DeviceId.toLowerCase() === 'abc'
    );
    expect(ownCase).toHaveLength(1);
    expect(ownCase[0]!.PlayState?.PositionTicks).toBe(220000000);
    const remoteCase = (await list(viewer)).filter(
      (r) => r.DeviceId.toLowerCase() === 'abc'
    );
    expect(remoteCase).toHaveLength(1);
    expect(remoteCase[0]!.PlayState?.PositionTicks).toBe(220000000);
    expect((await play(viewer, remoteCase[0]!.Id)).status).toBe(204);
    await expect.poll(() => caseWs.plays(), { timeout: 3000 }).toHaveLength(1);
    expect(
      await fixtureCommand({
        type: 'advance-remote-watch',
        profile: 'viewer',
        deviceId: 'ABC',
        positionMs: 33000,
      })
    ).toMatchObject({ type: 'remote-watch-advanced', previous: 22000 });
    expect(
      (await list(viewer, '?ActiveWithinSeconds=960')).filter(
        (r) => r.DeviceId.toLowerCase() === 'abc'
      )
    ).toHaveLength(1);
    expect(
      (await list(viewer)).find((r) => r.DeviceId.toLowerCase() === 'abc')
        ?.PlayState?.PositionTicks
    ).toBe(330000000);
    const snapshot = (await fixtureCommand({
      type: 'inspect-remote-watch',
    })) as {
      rows: {
        deviceId: string;
        endedAt: number | null;
        positionMs: number;
        profile: string;
        key: string;
        client: string;
      }[];
    };
    const variants = snapshot.rows.filter(
      (r) => r.profile === 'viewer' && r.deviceId?.toLowerCase() === 'abc'
    );
    expect(variants).toHaveLength(2);
    expect(
      variants.filter((r) => r.endedAt === null).map((r) => r.positionMs)
    ).toEqual([33000]);
    expect(
      await fixtureCommand({
        type: 'advance-remote-watch',
        profile: 'viewer',
        deviceId: 'abc',
        stop: true,
      })
    ).toMatchObject({ type: 'remote-watch-advanced', previous: 33000 });
    expect(
      (await list(viewer)).find((r) => r.DeviceId.toLowerCase() === 'abc')
        ?.PlayState?.PositionTicks
    ).toBeUndefined();

    // A mixed-version idle sweep must retire an old duplicate quietly and
    // preserve the real canonical playback's recency instead of making the
    // closed duplicate look newer.
    expect(
      await fixtureCommand({
        type: 'seed-remote-watch',
        profile: 'viewer',
        deviceId: 'abc',
        positionMs: 2000,
        legacy: true,
        ageMs: 3600000,
      })
    ).toBe('remote-watch-seeded');
    await seed('ABC', 35000);
    expect(await fixtureCommand({ type: 'sweep-remote-watch' })).toMatchObject({
      type: 'remote-watch-swept',
      closed: 1,
      reported: 0,
    });
    const afterSweep = (await list(viewer, '?ActiveWithinSeconds=960')).filter(
      (r) => r.DeviceId.toLowerCase() === 'abc'
    );
    expect(afterSweep).toHaveLength(1);
    expect(afterSweep[0]!.PlayState?.PositionTicks).toBe(350000000);

    // SQLite LOWER handles only ASCII. Even when the registered client's
    // casing differs, exact canonical keys and legacy adoption must both
    // preserve the position and never include another signed-in profile.
    const unicodeDevice = await signIn(
      f.uuid + '/Viewer',
      f.password + '/' + f.current,
      'é',
      'Unicode'
    );
    const unicodeWs = await connect(unicodeDevice);
    await register(unicodeDevice);
    await seed('É', 31000, false, 'Unicode');
    expect(
      await fixtureCommand({
        type: 'seed-remote-watch',
        profile: 'sibling',
        deviceId: 'É',
        positionMs: 91000,
        legacy: true,
        client: 'Unicode',
      })
    ).toBe('remote-watch-seeded');
    const unicode = (await list(viewer)).filter(
      (r) => r.DeviceId.toLowerCase() === 'é'
    );
    expect(unicode).toHaveLength(1);
    expect(unicode[0]!.PlayState?.PositionTicks).toBe(310000000);
    expect((await play(viewer, unicode[0]!.Id)).status).toBe(204);
    await expect
      .poll(() => unicodeWs.plays(), { timeout: 3000 })
      .toHaveLength(1);
    expect(
      (await list(sibling, '?ActiveWithinSeconds=960')).find(
        (r) => r.DeviceId === 'É'
      )?.PlayState?.PositionTicks
    ).toBe(910000000);
    const unicodeLegacy = await signIn(
      f.uuid + '/Viewer',
      f.password + '/' + f.current,
      'é',
      'UnicodeLegacy'
    );
    const legacyUnicodeWs = await connect(unicodeLegacy);
    await register(unicodeLegacy);
    await seed('É', 41000, true, 'UnicodeLegacy');
    expect(
      (await list(viewer)).find(
        (r) => r.DeviceId.toLowerCase() === 'é' && r.Id !== unicode[0]!.Id
      )?.PlayState?.PositionTicks
    ).toBe(410000000);
    expect(
      await fixtureCommand({
        type: 'advance-remote-watch',
        profile: 'viewer',
        client: 'UnicodeLegacy',
        deviceId: 'é',
        positionMs: 42000,
      })
    ).toMatchObject({ previous: 41000 });
    const unicodeAfter = (await list(viewer)).find(
      (r) => r.DeviceId.toLowerCase() === 'é' && r.Id !== unicode[0]!.Id
    )!;
    expect(unicodeAfter.PlayState?.PositionTicks).toBe(420000000);
    expect((await play(viewer, unicodeAfter.Id)).status).toBe(204);
    await expect
      .poll(() => legacyUnicodeWs.plays(), { timeout: 3000 })
      .toHaveLength(1);
    expect(unicodeWs.plays()).toHaveLength(1);

    // Canonical idle + newer legacy: an old server in a rolling upgrade
    // must not cause a stale history stop or hide the newest active state.
    expect(
      await fixtureCommand({
        type: 'seed-remote-watch',
        profile: 'viewer',
        deviceId: 'rolling',
        positionMs: 11000,
        ageMs: 3600000,
        baseId: 'tt9901001',
      })
    ).toBe('remote-watch-seeded');
    await seed('ROLLING', 47000, true);
    expect(await fixtureCommand({ type: 'sweep-remote-watch' })).toMatchObject({
      closed: 1,
      reported: 0,
      stopCalls: 0,
    });
    expect(
      (await list(viewer, '?ActiveWithinSeconds=960')).find(
        (r) => r.DeviceId.toLowerCase() === 'rolling'
      )?.PlayState?.PositionTicks
    ).toBe(470000000);

    // A check-in or legacy adoption arriving between selection and claim
    // invalidates the old snapshot. No history effects may run.
    for (const race of ['checkin', 'adopt']) {
      const deviceId = 'race-' + race;
      expect(
        await fixtureCommand({
          type: 'seed-remote-watch',
          profile: 'viewer',
          deviceId,
          positionMs: 16000,
          legacy: race === 'adopt',
          ageMs: 3600000,
        })
      ).toBe('remote-watch-seeded');
      expect(
        await fixtureCommand({
          type: 'sweep-remote-watch',
          race,
          deviceId,
          positionMs: 49000,
        })
      ).toMatchObject({ closed: 0, reported: 0, stopCalls: 0 });
      expect(
        (await list(viewer, '?ActiveWithinSeconds=960')).find(
          (r) => r.DeviceId === deviceId
        )?.PlayState?.PositionTicks
      ).toBe(490000000);
    }

    // A failed history write releases precisely the unsuccessful claim.
    // The next sweep retries and records the actual last reported position.
    expect(
      await fixtureCommand({
        type: 'seed-remote-watch',
        profile: 'viewer',
        deviceId: 'retry-history',
        positionMs: 21000,
        ageMs: 3600000,
        baseId: 'tt9901002',
      })
    ).toBe('remote-watch-seeded');
    expect(
      await fixtureCommand({ type: 'sweep-remote-watch', failRecord: true })
    ).toMatchObject({ closed: 0, stopCalls: 1 });
    const failed = (await fixtureCommand({ type: 'inspect-remote-watch' })) as {
      rows: typeof snapshot.rows;
    };
    expect(
      failed.rows.find((r) => r.deviceId === 'retry-history')?.endedAt
    ).toBeNull();
    expect(
      await fixtureCommand({
        type: 'sweep-remote-watch',
        fakeSink: 'tt9901002',
      })
    ).toMatchObject({
      closed: 1,
      stopCalls: 1,
      reported: 1,
      queuedStops: 1,
    });
    expect(
      await fixtureCommand({
        type: 'inspect-remote-history',
        baseId: 'tt9901002',
      })
    ).toMatchObject({ positionMs: 21000 });

    // A newer pending tick on the same history, after the old device is
    // claimed, must survive the timed stop and reach durable storage.
    expect(
      await fixtureCommand({
        type: 'seed-remote-watch',
        profile: 'viewer',
        deviceId: 'pending-progress',
        positionMs: 17000,
        ageMs: 3600000,
        baseId: 'tt9901003',
      })
    ).toBe('remote-watch-seeded');
    expect(
      await fixtureCommand({
        type: 'sweep-remote-watch',
        newerPending: 83000,
        equalHistory: true,
        fakeSink: 'tt9901003',
      })
    ).toMatchObject({ closed: 1, stopCalls: 1, reported: 0, queuedStops: 0 });
    expect(
      await fixtureCommand({
        type: 'inspect-remote-history',
        baseId: 'tt9901003',
      })
    ).toMatchObject({ positionMs: 83000 });

    // A newer write on another replica between the timed stop's read and
    // its upsert cannot be overwritten by the claimed idle snapshot.
    expect(
      await fixtureCommand({
        type: 'seed-remote-watch',
        profile: 'viewer',
        deviceId: 'persisted-progress',
        positionMs: 18000,
        ageMs: 3600000,
        baseId: 'tt9901004',
      })
    ).toBe('remote-watch-seeded');
    expect(
      await fixtureCommand({
        type: 'sweep-remote-watch',
        newerPersisted: 84000,
        fakeSink: 'tt9901004',
      })
    ).toMatchObject({ closed: 1, stopCalls: 1, reported: 0, queuedStops: 0 });
    expect(
      await fixtureCommand({
        type: 'inspect-remote-history',
        baseId: 'tt9901004',
      })
    ).toMatchObject({ positionMs: 84000 });

    // A buffered tick arriving during the stop's awaited write must still
    // suppress the now-superseded external stop, then flush its own position.
    expect(
      await fixtureCommand({
        type: 'seed-remote-watch',
        profile: 'viewer',
        deviceId: 'pending-during-write',
        positionMs: 19000,
        ageMs: 3600000,
        baseId: 'tt9901005',
      })
    ).toBe('remote-watch-seeded');
    expect(
      await fixtureCommand({
        type: 'sweep-remote-watch',
        newerPendingAtWrite: 85000,
        fakeSink: 'tt9901005',
      })
    ).toMatchObject({ closed: 1, stopCalls: 1, reported: 0, queuedStops: 0 });
    expect(
      await fixtureCommand({
        type: 'inspect-remote-history',
        baseId: 'tt9901005',
      })
    ).toMatchObject({ positionMs: 85000 });

    // The former name|DeviceId key also aliased distinct delimiters. A
    // progress report must not adopt another device's legacy row, and framed
    // state plus command targets must remain independent.
    const pipeA = await signIn(
      f.uuid + '/Viewer',
      f.password + '/' + f.current,
      'C',
      'A|B'
    );
    const pipeB = await signIn(
      f.uuid + '/Viewer',
      f.password + '/' + f.current,
      'B|C',
      'A'
    );
    const pipeAWs = await connect(pipeA);
    const pipeBWs = await connect(pipeB);
    await register(pipeA);
    await register(pipeB);
    await seed('C', 44000, true, 'A|B');
    expect(
      await fixtureCommand({
        type: 'advance-remote-watch',
        profile: 'viewer',
        client: 'A',
        deviceId: 'B|C',
        positionMs: 99000,
      })
    ).toMatchObject({ type: 'remote-watch-advanced', previous: null });
    await seed('B|C', 55000, false, 'A');
    const pipeList = await list(viewer);
    const pipeFirst = pipeList.find((r) => r.DeviceId === 'C')!;
    const pipeSecond = pipeList.find((r) => r.DeviceId === 'B|C')!;
    expect(pipeFirst.Id).not.toBe(pipeSecond.Id);
    expect(pipeFirst.PlayState?.PositionTicks).toBe(440000000);
    expect(pipeSecond.PlayState?.PositionTicks).toBe(550000000);
    expect((await play(viewer, pipeFirst.Id)).status).toBe(204);
    await expect.poll(() => pipeAWs.plays(), { timeout: 3000 }).toHaveLength(1);
    expect(pipeBWs.plays()).toHaveLength(0);
    expect((await play(viewer, pipeSecond.Id)).status).toBe(204);
    await expect.poll(() => pipeBWs.plays(), { timeout: 3000 }).toHaveLength(1);
    expect(pipeAWs.plays()).toHaveLength(1);
    expect(
      await fixtureCommand({
        type: 'advance-remote-watch',
        profile: 'viewer',
        client: 'A|B',
        deviceId: 'C',
        positionMs: 66000,
      })
    ).toMatchObject({ type: 'remote-watch-advanced', previous: 44000 });
    const currentPipe = await list(viewer);
    expect(
      currentPipe.find((r) => r.DeviceId === 'C')?.PlayState?.PositionTicks
    ).toBe(660000000);
    expect(
      currentPipe.find((r) => r.DeviceId === 'B|C')?.PlayState?.PositionTicks
    ).toBe(550000000);
    expect(
      (await list(sibling)).find((r) => r.DeviceId === sibling.device)
        ?.PlayState?.PositionTicks
    ).toBe(450000000);
  } finally {
    for (const socket of sockets) socket.terminate();
    if (child.connected) child.send('stop');
    await exited;
  }
}, 90000);
