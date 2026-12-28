import { fork, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { z } from 'zod';

const savedNotice = z.object({
  data: z.object({
    notice: z.object({
      id: z.string(),
      revision: z.number().int(),
      updatedAt: z.number().int(),
    }),
  }),
});

type Fixture = {
  origin: string;
  uuid: string;
  password: string;
  apiKey: string;
};
let fixture: Fixture;
let child: ReturnType<typeof fork>;
let exit: Promise<unknown[]>;
let cookie: string, token: string;
const password = randomUUID();
const json = { 'Content-Type': 'application/json', Accept: 'application/json' };
const adminPath = '/api/v1/dashboard/notices',
  viewerPath = '/jellyfin/Venaryo/Notices';
async function request(
  path: string,
  method = 'GET',
  headers: Record<string, string> = {},
  body?: unknown
) {
  const res = await fetch(fixture.origin + path, {
    method,
    headers: { ...json, ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'manual',
  });
  return {
    status: res.status,
    headers: res.headers,
    body: await res.json().catch(() => null),
  };
}
const admin = () => ({ Cookie: cookie });
const valid = () => ({ 'X-Emby-Token': token });
beforeAll(async () => {
  child = fork(
    fileURLToPath(
      new URL('../../../test/fixtures/self-pin.mjs', import.meta.url)
    ),
    [],
    {
      execArgv: ['--import', 'tsx'],
      silent: true,
      env: {
        ...process.env,
        AIOSTREAMS_AUTH: 'admin:' + password,
        AIOSTREAMS_AUTH_ADMINS: 'admin',
        DISABLE_RATE_LIMITS: 'true',
        REDIS_URI: '',
      },
    }
  );
  child.stdout!.resume();
  child.stderr!.resume();
  exit = once(child, 'exit');
  fixture = await Promise.race([
    once(child, 'message').then(([m]) => m as Fixture),
    exit.then(() => {
      throw Error('Disposable notice server stopped before becoming ready');
    }),
  ]);
  const session = await request(
    '/api/v1/auth/login',
    'POST',
    {},
    { username: 'admin', password }
  );
  expect(session.status).toBe(200);
  cookie = session.headers
    .getSetCookie()
    .find((c) => c.startsWith('aiostreams.session='))!
    .split(';')[0];
  const signIn = await request(
    '/jellyfin/Users/AuthenticateByName',
    'POST',
    {},
    { Username: fixture.uuid + '/Open', Pw: fixture.password }
  );
  expect(signIn.status).toBe(200);
  token = z
    .object({ AccessToken: z.string().min(1) })
    .parse(signIn.body).AccessToken;
}, 30000);
afterAll(async () => {
  if (child?.connected) child.send('stop');
  if (exit) await exit;
}, 15000);
it('keeps catalog targets typed, canonical and private', async () => {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [
      '--import',
      'tsx',
      '--test',
      '--test-force-exit',
      fileURLToPath(
        new URL('../../../test/fixtures/notice-targets.ts', import.meta.url)
      ),
    ],
    {
      env: {
        ...process.env,
        BASE_URL: 'http://127.0.0.1:3000',
        SECRET_KEY: '0'.repeat(64),
        REDIS_URI: '',
      },
      timeout: 20000,
    }
  );
  expect(stdout).toContain('fail 0');
}, 25000);
it('uses real viewer/admin authentication and does not replace standard Jellyfin notification endpoints', async () => {
  expect((await request(adminPath)).status).toBe(401);
  expect((await request(viewerPath)).status).toBe(401);
  expect(
    (await request(viewerPath, 'GET', { 'X-Emby-Token': fixture.apiKey }))
      .status
  ).toBe(403);
  expect((await request(adminPath, 'GET', valid())).status).toBe(401);
  expect((await request('/jellyfin/System/Info/Public')).body).toHaveProperty(
    'aiostreams.features.notices',
    1
  );
  expect((await request(viewerPath + '?limit=51', 'GET', valid())).status).toBe(
    400
  );
  expect(
    (await request(viewerPath + '?profile=sibling', 'GET', valid())).status
  ).toBe(400);
  expect(
    (await request('/jellyfin/Notifications/' + fixture.uuid, 'GET', valid()))
      .status
  ).toBe(200);
  expect(
    (await request(adminPath + '/targets?q=a', 'GET', admin())).status
  ).toBe(400);
  expect(
    (await request(adminPath + '/targets?q=Potter', 'GET', admin())).body
  ).toHaveProperty('data.items', []);
});
it('publishes, reads, edits, withdraws and deletes via actual loopback HTTP without publishing externally', async () => {
  const input = {
    title: 'Aviso de teste',
    body: '<b>texto literal</b>\nNão impede o play.',
    severity: 'warning',
    banner: true,
    notifyDevice: true,
    target: null,
    startsAt: null,
    expiresAt: null,
  };
  expect(
    (
      await request(
        adminPath,
        'POST',
        { ...admin(), Origin: 'https://unrelated.invalid' },
        input
      )
    ).status
  ).toBe(403);
  const create = await request(adminPath, 'POST', admin(), input);
  expect(create.status).toBe(201);
  const created = savedNotice.parse(create.body).data.notice;
  const id = created.id;
  const where = adminPath + '/' + id;
  expect((await request(viewerPath, 'GET', valid())).body).toHaveProperty(
    'total',
    0
  );
  expect((await request(where + '/publish', 'POST', admin())).status).toBe(400);
  const published = await request(where + '/publish', 'POST', admin(), {
    expectedUpdatedAt: created.updatedAt,
  });
  expect(published.status).toBe(200);
  const publishedNotice = savedNotice.parse(published.body).data.notice;
  const revision = publishedNotice.revision;
  const devicePath = viewerPath + '/Device';
  const grant = z
    .object({ grant: z.string() })
    .parse((await request(devicePath, 'POST', valid())).body).grant;
  const device = () =>
    request(devicePath, 'GET', { Authorization: 'Bearer ' + grant });
  expect((await device()).body).toEqual({
    items: [
      { id, revision, title: input.title, body: input.body, expiresAt: null },
    ],
  });
  const inbox = await request(viewerPath, 'GET', valid());
  expect(inbox.body).toHaveProperty('banner.id', id);
  expect(inbox.body).toHaveProperty('unreadCount', 1);
  expect(inbox.body).toHaveProperty('countValidUntil', null);
  expect(inbox.body).toHaveProperty('items.0.body', input.body);
  expect(inbox.headers.get('cache-control')).toContain('no-store');
  expect(
    (
      await request(viewerPath + '/' + id + '/read', 'POST', valid(), {
        revision,
      })
    ).status
  ).toBe(200);
  expect((await request(viewerPath, 'GET', valid())).body).toHaveProperty(
    'banner',
    null
  );
  expect((await device()).body).toEqual({ items: [] });
  expect((await request(where, 'PUT', admin(), input)).status).toBe(400);
  const update = await request(where, 'PUT', admin(), {
    ...input,
    banner: false,
    notifyDevice: false,
    target: { kind: 'series', provider: 'tmdb', id: '701', label: 'Fixture' },
    expectedUpdatedAt: publishedNotice.updatedAt,
  });
  expect(update.status).toBe(200);
  expect(
    (
      await request(viewerPath + '/' + id + '/read', 'POST', valid(), {
        revision,
      })
    ).status
  ).toBe(409);
  expect((await request(viewerPath, 'GET', valid())).body).toHaveProperty(
    'total',
    0
  );
  expect(
    (await request(viewerPath + '/Title?kind=movie&tmdb=701', 'GET', valid()))
      .body
  ).toHaveProperty('total', 0);
  expect(
    (await request(viewerPath + '/Title?kind=series&tmdb=701', 'GET', valid()))
      .body
  ).toHaveProperty('items.0.read', false);
  expect(
    (await request(viewerPath + '/Title?kind=series&tmdb=abc', 'GET', valid()))
      .status
  ).toBe(400);
  const latest = savedNotice.parse(update.body).data.notice;
  for (const [path, method] of [
    [where + '/withdraw', 'POST'],
    [where, 'DELETE'],
  ] as const) {
    expect((await request(path, method, admin())).status).toBe(400);
    expect(
      (
        await request(path, method, admin(), {
          expectedUpdatedAt: publishedNotice.updatedAt,
        })
      ).status
    ).toBe(409);
  }
  const withdrawal = await request(where + '/withdraw', 'POST', admin(), {
    expectedUpdatedAt: latest.updatedAt,
  });
  expect(withdrawal.status).toBe(200);
  const withdrawn = savedNotice.parse(withdrawal.body).data.notice;
  expect(
    (await request(viewerPath + '/Title?kind=series&tmdb=701', 'GET', valid()))
      .body
  ).toHaveProperty('total', 0);
  expect(
    (
      await request(where, 'DELETE', admin(), {
        expectedUpdatedAt: withdrawn.updatedAt,
      })
    ).status
  ).toBe(200);
  expect((await request(adminPath, 'GET', admin())).body).toHaveProperty(
    'data.total',
    0
  );
}, 30000);

it('accepts two simultaneous read-all requests for the same viewer', async () => {
  const input = {
    title: 'Concurrent fixture',
    body: 'Synthetic notice.',
    severity: 'info',
    banner: false,
    target: null,
    startsAt: null,
    expiresAt: null,
  };
  const created = savedNotice.parse(
    (await request(adminPath, 'POST', admin(), input)).body
  ).data.notice;
  const where = adminPath + '/' + created.id;
  let current = created;
  try {
    const published = await request(where + '/publish', 'POST', admin(), {
      expectedUpdatedAt: created.updatedAt,
    });
    expect(published.status).toBe(200);
    current = savedNotice.parse(published.body).data.notice;
    expect((await request(viewerPath, 'GET', valid())).body).toHaveProperty(
      'unreadCount',
      1
    );
    const responses = await Promise.all(
      Array.from({ length: 2 }, () =>
        request(viewerPath + '/read-all', 'POST', valid(), {})
      )
    );
    for (const res of responses) {
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ ok: true });
    }
    const inbox = await request(viewerPath, 'GET', valid());
    expect(inbox.body).toHaveProperty('unreadCount', 0);
    expect(inbox.body).toHaveProperty('items.0.read', true);
  } finally {
    expect(
      (
        await request(where, 'DELETE', admin(), {
          expectedUpdatedAt: current.updatedAt,
        })
      ).status
    ).toBe(200);
  }
});

it('delivers a series notice through the single-Ids lookup used by the player', async () => {
  const series = 'a12102000000d460eeffffffff000000';
  const movie = 'a11101000000d460eeffffffff000000';
  const target = { kind: 'series', provider: 'imdb', id: 'tt13918446' };
  const created = await request(adminPath, 'POST', admin(), {
    title: 'Series only',
    body: 'Check the source',
    severity: 'info',
    banner: false,
    target: { ...target, label: 'Harry Potter' },
    startsAt: null,
    expiresAt: null,
  });
  const draft = savedNotice.parse(created.body).data.notice;
  const published = await request(
    adminPath + '/' + draft.id + '/publish',
    'POST',
    admin(),
    {
      expectedUpdatedAt: draft.updatedAt,
    }
  );
  const live = savedNotice.parse(published.body).data.notice;
  try {
    const lookup = async (ids: string) => {
      const response = await request(
        '/jellyfin/Items?Ids=' + ids + '&Fields=Overview,ProviderIds,People',
        'GET',
        valid()
      );
      expect(response.status).toBe(200);
      return z
        .object({ Items: z.array(z.record(z.string(), z.unknown())) })
        .parse(response.body).Items;
    };
    for (const [id, kind] of [
      [series, 'series'],
      [movie, 'movie'],
    ] as const) {
      const [item] = await lookup(id);
      expect(item).toMatchObject({
        Id: id,
        VenaryoNoticeTarget: { ...target, kind },
      });
      expect(item).not.toHaveProperty('_aio');
      const identity = z
        .object({ kind: z.string(), provider: z.string(), id: z.string() })
        .parse(item.VenaryoNoticeTarget);
      const query = new URLSearchParams({
        kind: identity.kind,
        [identity.provider]: identity.id,
      });
      const notices = await request(
        viewerPath + '/Title?' + query,
        'GET',
        valid()
      );
      expect(notices.status).toBe(200);
      expect(notices.body).toHaveProperty('total', kind === 'series' ? 1 : 0);
      if (kind === 'series')
        expect(notices.body).toHaveProperty('items.0.id', live.id);
    }
    const batch = await lookup(series + ',' + movie);
    expect(batch).toHaveLength(2);
    for (const item of batch)
      expect(item).not.toHaveProperty('VenaryoNoticeTarget');
  } finally {
    await request(adminPath + '/' + live.id, 'DELETE', admin(), {
      expectedUpdatedAt: live.updatedAt,
    });
  }
}, 30000);

it('limits background grants to unread device notifications', async () => {
  const path = viewerPath + '/Device';
  expect((await request(path, 'POST')).status).toBe(401);
  expect(
    (await request(path, 'POST', { 'X-Emby-Token': fixture.apiKey })).status
  ).toBe(403);
  const issued = await request(path, 'POST', valid());
  const { grant } = z.object({ grant: z.string() }).parse(issued.body);
  const headers = { Authorization: 'Bearer ' + grant };
  expect((await request(viewerPath, 'GET', headers)).status).toBe(401);
  expect(
    (await request(viewerPath + '/read-all', 'POST', headers)).status
  ).toBe(401);
  expect((await request(path, 'POST', headers)).status).toBe(401);
  const result = await request(path, 'GET', headers);
  expect(result.status).toBe(200);
  expect(result.body).toEqual({ items: [] });
  expect(result.headers.get('cache-control')).toContain('no-store');
});
it('accepts exactly one canonical title ID per viewer query, without combining unrelated works', async () => {
  const distinct = [
    ['imdb', 'tt1234567'],
    ['tmdb', '701'],
    ['tvdb', '701'],
    ['kitsu', '701'],
    ['anilist', '701'],
    ['mal', '701'],
    ['anidb', '701'],
    ['simkl', '701'],
    ['trakt', '701'],
  ] as const;
  const published: Array<{ id: string; updatedAt: number }> = [];
  try {
    for (const [provider, id] of distinct) {
      const input = {
        title: 'Notice for ' + provider,
        body: 'Synthetic, unrelated title.',
        severity: 'info',
        banner: false,
        target: { kind: 'series', provider, id, label: 'Work ' + provider },
        startsAt: null,
        expiresAt: null,
      };
      const created = await request(adminPath, 'POST', admin(), input);
      expect(created.status).toBe(201);
      const draft = savedNotice.parse(created.body).data.notice;
      const response = await request(
        adminPath + '/' + draft.id + '/publish',
        'POST',
        admin(),
        { expectedUpdatedAt: draft.updatedAt }
      );
      expect(response.status).toBe(200);
      published.push(savedNotice.parse(response.body).data.notice);
    }
    const prefix = viewerPath + '/Title?kind=series';
    for (const query of [
      '',
      '&imdb=tt1234567&tmdb=701',
      '&tmdb=701&tvdb=701',
      '&tmdb=701&tmdb=702',
      '&tmdb=701&tmdb=701',
      '&tmdb%5B%5D=701',
      '&tmdb=701&unexpected=702',
      '&tmdb=',
    ]) {
      const rejected = await request(prefix + query, 'GET', valid());
      expect(rejected.status, query).toBe(400);
      expect(rejected.body).not.toHaveProperty('items');
    }
    for (const [i, [provider, id]] of distinct.entries()) {
      const result = await request(
        prefix + '&' + provider + '=' + id + '&limit=1&offset=0',
        'GET',
        valid()
      );
      expect(result.status).toBe(200);
      expect(result.body).toHaveProperty('total', 1);
      expect(result.body).toHaveProperty('items.0.id', published[i].id);
    }
  } finally {
    for (const { id, updatedAt } of published)
      expect(
        (
          await request(adminPath + '/' + id, 'DELETE', admin(), {
            expectedUpdatedAt: updatedAt,
          })
        ).status
      ).toBe(200);
  }
}, 30000);

it('shows admin-only notification evidence, deduplicated reads and paginated records without content or account data', async () => {
  const path = '/api/v1/dashboard/notification-history';
  expect((await request(path)).status).toBe(401);
  expect((await request(path, 'GET', valid())).status).toBe(401);
  expect((await request(path + '?limit=101', 'GET', admin())).status).toBe(400);
  expect((await request(path + '?beforeAt=123', 'GET', admin())).status).toBe(
    400
  );
  const list = async (query = '?days=7&kind=notice&limit=100') => {
    const response = await request(path + query, 'GET', admin());
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toContain('no-store');
    return z
      .object({
        data: z
          .object({
            items: z.array(
              z
                .object({
                  id: z.string(),
                  state: z.string(),
                  channel: z.string(),
                  httpStatus: z.number().nullable(),
                })
                .passthrough()
            ),
            counts: z.record(z.string(), z.number()),
            next: z.object({ at: z.number(), id: z.string() }).nullable(),
          })
          .passthrough(),
      })
      .parse(response.body).data;
  };
  const before = await list();
  const input = {
    title: 'private_history_fixture_title',
    body: 'private_history_fixture_text',
    severity: 'info',
    banner: false,
    notifyDevice: true,
    target: null,
    startsAt: null,
    expiresAt: null,
  };
  const created = savedNotice.parse(
    (await request(adminPath, 'POST', admin(), input)).body
  ).data.notice;
  const where = adminPath + '/' + created.id;
  let current = created;
  try {
    current = savedNotice.parse(
      (
        await request(where + '/publish', 'POST', admin(), {
          expectedUpdatedAt: current.updatedAt,
        })
      ).body
    ).data.notice;
    const devicePath = viewerPath + '/Device';
    const grant = z
      .object({ grant: z.string() })
      .parse((await request(devicePath, 'POST', valid())).body).grant;
    const delivered = await request(devicePath, 'GET', {
      Authorization: 'Bearer ' + grant,
    });
    expect(
      z
        .object({ items: z.array(z.object({ id: z.string() })) })
        .parse(delivered.body)
        .items.some((item) => item.id === created.id)
    ).toBe(true);
    for (let i = 0; i < 2; i++)
      expect(
        (
          await request(
            viewerPath + '/' + created.id + '/read',
            'POST',
            valid(),
            { revision: current.revision }
          )
        ).status
      ).toBe(200);
    await expect
      .poll(async () => (await list()).counts.feed_written ?? 0)
      .toBeGreaterThan(before.counts.feed_written ?? 0);
    await expect
      .poll(async () => (await list()).counts.published ?? 0)
      .toBe((before.counts.published ?? 0) + 1);
    await expect
      .poll(async () => (await list()).counts.read ?? 0)
      .toBe((before.counts.read ?? 0) + 1);
    const after = await list();
    expect(
      after.items.some(
        (event: any) =>
          event.state === 'feed_written' &&
          event.channel === 'device' &&
          event.httpStatus === 200
      )
    ).toBe(true);
    const wire = JSON.stringify(after);
    for (const privateValue of [
      input.title,
      input.body,
      created.id,
      fixture.uuid,
      token,
      grant,
    ])
      expect(wire).not.toContain(privateValue);
    const first = await list('?limit=1&kind=notice');
    expect(first.items.length).toBe(1);
    expect(first.next).toBeTruthy();
    const second = await list(
      '?limit=1&kind=notice&beforeAt=' +
        first.next!.at +
        '&beforeId=' +
        first.next!.id
    );
    expect(second.items[0].id).not.toBe(first.items[0].id);
  } finally {
    await request(where, 'DELETE', admin(), {
      expectedUpdatedAt: current.updatedAt,
    });
  }
}, 30000);
