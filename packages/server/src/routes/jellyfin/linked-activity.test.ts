import { fork } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

type Fixture = {
  origin: string;
  uuid: string;
  password: string;
  current: string;
  ownerPin: string;
};

function startFixture() {
  const child = fork(
    fileURLToPath(
      new URL('../../../test/fixtures/self-pin.mjs', import.meta.url)
    ),
    { execArgv: ['--import', 'tsx'], silent: true }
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
      throw new Error('fixture exited before startup');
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

type SignedIn = { User: { Id: string }; AccessToken: string };

const authHeader = (token: string) =>
  `MediaBrowser Client="AIOStreams Web", DeviceId="fixture", Token="${token}"`;

function requests(origin: string) {
  const send = (path: string, token?: string, body?: unknown) =>
    fetch(origin + '/jellyfin' + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: authHeader(token) } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const authenticate = async (username: string, secret: string) => {
    const response = await send('/Users/AuthenticateByName', undefined, {
      Username: username,
      Pw: secret,
    });
    expect(response.status).toBe(200);
    return (await response.json()) as SignedIn;
  };
  return { send, authenticate };
}

interface Counts {
  played: number;
  movies: number;
  episodes: number;
  inProgress: number;
  favorites: number;
  lastAt: number | null;
}

interface WebUserRow {
  user: { Id: string; Name: string; aiostreams?: { owner?: boolean } };
  avatar: string | null;
  hidden: boolean;
  locked: boolean;
  linked?: boolean;
  historyOf: string;
  counts: Counts | null;
}

interface SessionRow {
  UserId: string;
  UserName: string;
}

interface HistoryPageRow {
  items: {
    userId: string;
    itemKey: string;
    item: { Id: string; Name?: string };
  }[];
  cursor: string | null;
}

/** One fixture reply; commands run in order, so the next message answers. */
function asker(child: NonNullable<ReturnType<typeof startFixture>['child']>) {
  return async (command: Record<string, unknown>) => {
    child.send(command);
    const [message] = await Promise.race([
      once(child, 'message'),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('fixture reply timeout')), 15_000)
      ),
    ]);
    const reply = message as { type?: string; err?: string };
    if (reply?.type?.endsWith('failed')) {
      throw new Error(`fixture command failed: ${reply.err}`);
    }
    return reply as { type: string; uuid?: string; password?: string };
  };
}

it('shows linked accounts, their history and sessions to the source owner, read-only', async () => {
  const running = startFixture();
  try {
    const f = await running.ready;
    const ask = asker(running.child);
    const main = requests(f.origin);
    const owner = await main.authenticate(
      `${f.uuid}/Fixture owner`,
      `${f.password}/${f.ownerPin}`
    );

    // The instance's own rows and the linked account's interleave in time, so
    // a merged page must order across uuids, not per account. A final pair of
    // rows shares one sortAt across accounts, exercising the cursor's
    // equal-sortAt branch at a page boundary.
    await ask({
      type: 'seed-watch-history',
      count: 2,
      ascending: false,
      sortOffset: 90_000,
    });
    const created = await ask({
      type: 'create-linked-viewer',
      name: 'yuebot',
      history: 2,
      session: true,
      ascending: true,
    });
    expect(created.uuid).toBeTruthy();
    const linkedId = created.uuid!.replaceAll('-', '');
    const tieSortAt = Date.now() + 300_000;
    await ask({
      type: 'seed-watch-history',
      count: 1,
      baseOffset: 10,
      exactSortAt: tieSortAt,
    });
    await ask({
      type: 'seed-watch-history',
      uuid: created.uuid,
      count: 1,
      baseOffset: 20,
      exactSortAt: tieSortAt,
    });

    const activity = await main.send('/AIOStreams/Activity', owner.AccessToken);
    expect(activity.status).toBe(200);
    const data = (await activity.json()) as {
      users: WebUserRow[];
      sessions: SessionRow[];
    };
    const linked = data.users.find((u) => u.user.Name === 'yuebot');
    expect(linked).toBeTruthy();
    expect(linked!.linked).toBe(true);
    expect(linked!.locked).toBe(true);
    expect(linked!.hidden).toBe(false);
    expect(linked!.counts?.played).toBe(3);
    expect(linked!.user.Id).toBe(linkedId);
    expect(linked!.historyOf).toBe(linkedId);
    // A linked account is never the instance's owner in the client contract.
    expect(linked!.user.aiostreams?.owner).toBe(false);
    const session = data.sessions.find((s) => s.UserId === linkedId);
    expect(session?.UserName).toBe('yuebot');

    const whole = (await (
      await main.send('/AIOStreams/History?limit=10', owner.AccessToken)
    ).json()) as HistoryPageRow;
    // The tied pair leads, ordered by uuid ascending within the shared sortAt.
    const ownerFirst = f.uuid < created.uuid!;
    expect(whole.items.map((i) => i.itemKey).slice(0, 2)).toEqual(
      ownerFirst
        ? ['m|tt9100010', 'm|tt9100020']
        : ['m|tt9100020', 'm|tt9100010']
    );
    expect(whole.items.map((i) => i.userId).slice(0, 2)).toEqual(
      ownerFirst ? [owner.User.Id, linkedId] : [linkedId, owner.User.Id]
    );
    expect(whole.items.map((i) => i.itemKey).slice(2)).toEqual([
      'm|tt9100000',
      'm|tt9000001',
      'm|tt9100001',
      'm|tt9000000',
    ]);
    expect(whole.items.map((i) => i.userId).slice(2)).toEqual([
      owner.User.Id,
      linkedId,
      owner.User.Id,
      linkedId,
    ]);

    // Paging one row at a time repeats the merged order, cursor included.
    const paged: string[] = [];
    let cursor: string | null | undefined;
    for (let guard = 0; guard < 12; guard++) {
      const url =
        '/AIOStreams/History?limit=1' + (cursor ? `&cursor=${cursor}` : '');
      const page = (await (
        await main.send(url, owner.AccessToken)
      ).json()) as HistoryPageRow;
      paged.push(...page.items.map((i) => i.itemKey));
      if (!page.cursor) break;
      cursor = page.cursor;
    }
    expect(paged).toEqual(whole.items.map((i) => i.itemKey));

    const scoped = (await (
      await main.send(
        `/AIOStreams/History?userId=${linkedId}`,
        owner.AccessToken
      )
    ).json()) as HistoryPageRow;
    expect(scoped.items).toHaveLength(3);
    expect(scoped.items.every((i) => i.userId === linkedId)).toBe(true);

    // Reading does not grant editing or switching: clear and token refuse a
    // linked account's id even from the owner.
    const clear = await main.send(
      '/AIOStreams/History/Clear',
      owner.AccessToken,
      {
        userId: linkedId,
        itemKeys: ['m|tt9000000'],
      }
    );
    expect(clear.status).toBe(404);
    const token = await main.send('/AIOStreams/Token', owner.AccessToken, {
      UserId: linkedId,
      Pw: f.password,
    });
    expect(token.status).toBe(404);
  } finally {
    await running.stop();
  }
}, 60_000);

it('keeps linked accounts out of other profiles while their own view stays self-only', async () => {
  const running = startFixture();
  try {
    const f = await running.ready;
    const ask = asker(running.child);
    const main = requests(f.origin);
    const viewer = await main.authenticate(
      `${f.uuid}/Viewer`,
      `${f.password}/${f.current}`
    );
    const created = await ask({
      type: 'create-linked-viewer',
      name: 'mailuser',
      email: 'user@example.com',
      history: 1,
    });
    expect(created.uuid).toBeTruthy();
    const linkedId = created.uuid!.replaceAll('-', '');

    // A non-owner profile of the source instance sees no linked accounts.
    const viewerData = (await (
      await main.send('/AIOStreams/Activity', viewer.AccessToken)
    ).json()) as { users: WebUserRow[]; sessions: SessionRow[] };
    expect(viewerData.users.map((u) => u.user.Name)).toEqual(['Viewer']);
    expect(viewerData.sessions).toEqual([]);

    // The linked account signs in with its own credential and sees only
    // itself, its own counts and its own history.
    const linked = await main.authenticate(created.uuid!, created.password!);
    const linkedData = (await (
      await main.send('/AIOStreams/Activity', linked.AccessToken)
    ).json()) as { users: WebUserRow[]; sessions: SessionRow[] };
    expect(linkedData.users).toHaveLength(1);
    expect(linkedData.users[0]!.user.Name).toBe('mailuser');
    expect(linkedData.users[0]!.linked).toBe(false);
    expect(linkedData.users[0]!.counts?.played).toBe(1);
    expect(linkedData.sessions).toEqual([]);
    const own = (await (
      await main.send('/AIOStreams/History', linked.AccessToken)
    ).json()) as HistoryPageRow;
    expect(own.items).toHaveLength(1);
    expect(own.items[0]!.userId).toBe(linkedId);
    // And it may not read the source account's history by id.
    const foreign = await main.send(
      `/AIOStreams/History?userId=${f.uuid.replaceAll('-', '')}`,
      linked.AccessToken
    );
    expect(foreign.status).toBe(404);
  } finally {
    await running.stop();
  }
}, 60_000);

it('hides disabled linked accounts from the source owner', async () => {
  const running = startFixture();
  try {
    const f = await running.ready;
    const ask = asker(running.child);
    const main = requests(f.origin);
    const owner = await main.authenticate(
      `${f.uuid}/Fixture owner`,
      `${f.password}/${f.ownerPin}`
    );
    await ask({
      type: 'create-linked-viewer',
      name: 'gone',
      history: 1,
      disabled: true,
    });
    await ask({ type: 'create-linked-viewer', name: 'stay', history: 1 });
    const data = (await (
      await main.send('/AIOStreams/Activity', owner.AccessToken)
    ).json()) as { users: WebUserRow[] };
    const names = data.users.map((u) => u.user.Name);
    expect(names).toContain('stay');
    expect(names).not.toContain('gone');
  } finally {
    await running.stop();
  }
}, 60_000);
