import { fork } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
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
  legacyToken: string;
};

type SignedIn = { AccessToken: string };
type View = {
  managed: boolean;
  total: number;
  sessions: { id: string; current: boolean; device: string | null }[];
};

it('lists only authorized devices, revokes on both replicas and preserves current and unrelated accounts', async () => {
  const child = fork(
    fileURLToPath(
      new URL('../../../test/fixtures/self-pin.mjs', import.meta.url)
    ),
    ['--two-contexts', '--gateway-fixture'],
    { execArgv: ['--import', 'tsx'], silent: true }
  );
  child.stdout!.resume();
  child.stderr!.resume();
  const exited = once(child, 'exit');
  try {
    const f = await Promise.race([
      once(child, 'message').then(([m]) => m as Fixture),
      exited.then(() => {
        throw new Error('Fixture exited before startup');
      }),
    ]);
    const send = (
      path: string,
      token = '',
      body?: unknown,
      device = 'Fixture phone',
      origin = f.origin
    ) =>
      fetch(origin + '/jellyfin' + path, {
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `MediaBrowser Client="Fixture", Device="${device}", DeviceId="${device.replaceAll(' ', '-')}", Version="1.0"${token ? `, Token="${token}"` : ''}`,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    const signIn = async (name: string, password: string, device: string) => {
      const r = await send(
        '/Users/AuthenticateByName',
        '',
        { Username: name, Pw: password },
        device
      );
      expect(r.status).toBe(200);
      return ((await r.json()) as SignedIn).AccessToken;
    };
    const list = async (token: string): Promise<View> => {
      const r = await send('/Venaryo/Sessions', token);
      expect(r.status).toBe(200);
      return r.json() as Promise<View>;
    };
    const owner = await signIn(
      f.uuid + '/Fixture owner',
      f.password + '/' + f.ownerPin,
      'Owner desktop'
    );
    const viewer = await signIn(
      f.uuid + '/Viewer',
      f.password + '/' + f.current,
      'Viewer phone'
    );
    const second = await signIn(
      f.uuid + '/Viewer',
      f.password + '/' + f.current,
      'Viewer laptop'
    );
    const sibling = await signIn(
      f.uuid + '/Sibling',
      f.password + '/' + f.sibling,
      'Sibling TV'
    );

    const linkedMessage = once(child, 'message');
    child.send({ type: 'create-linked-viewer', name: 'session-linked-viewer' });
    const [linked] = (await linkedMessage) as [
      { type: string; uuid: string; password: string },
    ];
    expect(linked.type).toBe('linked-created');
    const other = await signIn(linked.uuid, linked.password, 'Other account');
    const ownerList = await list(owner);
    expect(ownerList.total).toBe(4);
    expect(ownerList.sessions[0]).toMatchObject({
      current: true,
      device: 'Owner desktop',
    });
    const viewerList = await list(viewer);
    expect(viewerList.total).toBe(2);
    expect(viewerList.sessions.map((s) => s.device).sort()).toEqual([
      'Viewer laptop',
      'Viewer phone',
    ]);
    const otherList = await list(other);
    expect(otherList.total).toBe(1);
    const siblingId = ownerList.sessions.find(
      (s) => s.device === 'Sibling TV'
    )!.id;
    const secondId = viewerList.sessions.find(
      (s) => s.device === 'Viewer laptop'
    )!.id;
    const current = viewerList.sessions.find((s) => s.current)!.id;
    expect((await send('/Venaryo/Sessions', f.apiKey)).status).toBe(403);
    expect((await list(f.legacyToken)).managed).toBe(false);
    expect(
      (await send('/Venaryo/Sessions/RevokeOthers', f.legacyToken, {})).status
    ).toBe(409);
    expect(
      (await send('/Venaryo/Sessions/Revoke', viewer, { id: current })).status
    ).toBe(400);
    expect(
      (await send('/Venaryo/Sessions/Revoke', viewer, { id: siblingId })).status
    ).toBe(404);
    expect(
      (
        await send('/Venaryo/Sessions/Revoke', owner, {
          id: otherList.sessions[0].id,
        })
      ).status
    ).toBe(404);
    expect(
      (
        await send(
          '/Venaryo/Sessions/Revoke',
          viewer,
          { id: secondId },
          'Viewer phone',
          f.peerOrigin
        )
      ).status
    ).toBe(200);
    expect((await send('/Users/Me', second)).status).toBe(401);
    expect(
      (
        await send(
          '/Users/Me',
          second,
          undefined,
          'Viewer laptop',
          f.peerOrigin
        )
      ).status
    ).toBe(401);
    const access = await fetch(f.origin + '/jellyfin/Venaryo/Access', {
      headers: { 'X-Emby-Token': second },
    });
    expect(await access.json()).toEqual({ reason: 'session' });
    expect((await list(viewer)).total).toBe(1);
    expect((await send('/Users/Me', sibling)).status).toBe(200);
    const revoked = await send('/Venaryo/Sessions/RevokeOthers', owner, {});
    expect(await revoked.json()).toEqual({ revoked: 2 });
    expect((await send('/Users/Me', viewer)).status).toBe(401);
    expect((await send('/Users/Me', sibling)).status).toBe(401);
    expect((await send('/Users/Me', owner)).status).toBe(200);
    expect((await send('/Users/Me', other)).status).toBe(200);
    expect((await list(owner)).total).toBe(1);
    expect((await send('/Sessions/Logout', owner, {})).status).toBe(204);
    expect(
      (await send('/Users/Me', owner, undefined, 'Owner desktop', f.peerOrigin))
        .status
    ).toBe(401);
    expect((await send('/Sessions/Logout', owner, {})).status).toBe(204);
  } finally {
    if (child.connected) child.send('stop');
    await exited;
  }
}, 90_000);
