import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DbDriver } from '@aiostreams/core/dist/db/driver/types.js';
import type { EpisodeCycle } from './discovery.js';
import type { JellyfinRequestContext } from './context.js';
import { hash } from '../../utils/catalog-digest.js';
import { notificationHistoryObserverStatus } from '../../utils/notification-history.js';
import { viewerDenial } from '../../viewer-policy.js';

vi.mock('../../viewer-policy.js', () => ({ viewerDenial: vi.fn(() => null) }));

const target = (sealed: string) =>
  'https://discord.com/api/webhooks/' +
  (sealed === 'different' ? '123456789012345679/' : '123456789012345678/') +
  (sealed === 'different' ? 'y' : 'x').repeat(60);
vi.mock('@aiostreams/core', async () => {
  const path = new URL('../../../../core/dist/', import.meta.url).pathname;
  await import(path + 'config/index.js');
  return {
    ...(await import(path + 'db/db.js')),
    ...(await import(path + 'db/sql.js')),
    ...(await import(path + 'db/repositories/notification-history.js')),
    config: { bootstrap: { baseUrl: 'https://example.invalid' } },
    decryptString: (sealed: string) => ({
      success: true,
      data: target(sealed),
    }),
  };
});

let dir: string, db: DbDriver, now: number, databaseUri: string;
let testIndex = 0;
const series = 'a1' + '0'.repeat(30);
const episode = (n: number) => 'a1' + n.toString(16).padStart(30, '0');
const ctx = (profile: string) =>
  ({ uuid: 'viewer', profile: { id: profile } }) as JellyfinRequestContext;
const cycle = () =>
  ({
    stopped: () => false,
    fail: vi.fn(),
    delivered: 0,
    retries: 0,
    abandoned: 0,
  }) as unknown as EpisodeCycle;
const ok = () => Response.json({ id: 'receipt' });
const limited = (global = false) =>
  new Response(null, {
    status: 429,
    headers: {
      'Retry-After': '600',
      'X-RateLimit-Scope': global ? 'global' : 'shared',
    },
  });

async function open() {
  const { initDb } = await import('@aiostreams/core');
  db = await initDb(databaseUri);
}
async function addProfile(profile: string, sealed: string) {
  await db.exec(
    "INSERT INTO viewer_interests(uuid,profile,item,followed,changed) VALUES ('viewer',?,?,1,1)",
    [profile, series]
  );
  await db.exec(
    "INSERT INTO episode_preferences(uuid,profile,language,resolution,webhook) VALUES ('viewer',?,'','',?)",
    [profile, sealed]
  );
}
async function enqueue(
  profile: string,
  sealed: string,
  n: number,
  previousAttempts = 0
) {
  await db.exec(
    'INSERT INTO episode_alerts(uuid,profile,item,episode,id,title,body,created,discord_target,discord_due,discord_attempts) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
    [
      'viewer',
      profile,
      series,
      episode(n),
      'alert-' + n,
      'Example',
      'S1E' + n,
      now,
      hash(sealed),
      now,
      previousAttempts,
    ]
  );
}
async function send(profile: string) {
  const { deliverEpisodes } = await import('./episode-delivery.js');
  const result = cycle();
  await deliverEpisodes(ctx(profile), result);
  return result;
}
beforeEach(async () => {
  vi.mocked(viewerDenial).mockReturnValue(null);
  vi.stubEnv('SECRET_KEY', '0'.repeat(64));
  vi.stubEnv('BASE_URL', 'https://example.invalid');
  dir = await mkdtemp(join(tmpdir(), 'personal-delivery-'));
  // Only accept a private Unix socket and disposable, numbered test DBs.
  // Never read an application's configured PostgreSQL URL or credentials.
  const socket = process.env.VENARYO_EPISODE_TEST_PG_SOCKET;
  if (socket && !/^\/tmp\/venaryo-episode-pg\.[a-z0-9]+\/sock$/i.test(socket))
    throw Error('Expected a disposable local episode-delivery test socket');
  databaseUri = socket
    ? 'postgresql://postgres@localhost/venaryo_delivery_test' +
      ++testIndex +
      '?host=' +
      encodeURIComponent(socket)
    : 'sqlite://' + join(dir, 'queue.db');
  now = Date.now();
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  await open();
  await db.exec(
    "INSERT INTO users(uuid,password_hash,config,config_salt) VALUES('viewer','test','{}','test')"
  );
  await addProfile('a', 'first');
});
const historyIdle = () =>
  vi.waitFor(
    () => expect(notificationHistoryObserverStatus().pending).toBe(0),
    { timeout: 5000 }
  );
afterEach(async () => {
  await historyIdle();
  const { closeDb } = await import('@aiostreams/core');
  await closeDb();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});
it('keeps a Discord deadline for fresh episodes, restarts, and other profiles sharing the same webhook', async () => {
  const outbound = vi
    .fn()
    .mockResolvedValueOnce(limited())
    .mockImplementation(async () => ok());
  vi.stubGlobal('fetch', outbound);
  await enqueue('a', 'first', 1);
  await send('a');
  await historyIdle();
  const history = await db.one(
    'SELECT state,http_status,attempt,retry_after_ms,next_action,next_at FROM notification_history'
  );
  expect(history.state).toBe('rate_limited');
  expect(history.http_status).toBe(429);
  expect(Number(history.attempt)).toBe(1);
  expect(Number(history.retry_after_ms)).toBe(600_000);
  expect(history.next_action).toBe('retry_scheduled');
  expect(Number(history.next_at)).toBe(now + 600_000);
  const { closeDb } = await import('@aiostreams/core');
  await closeDb();
  await open();
  await enqueue('a', 'first', 2);
  await addProfile('b', 'other-ciphertext');
  await enqueue('b', 'other-ciphertext', 3);
  await send('a');
  await send('b');
  expect(outbound).toHaveBeenCalledTimes(1);
  expect(
    (
      await db.one(
        "SELECT discord_attempts AS attempts FROM episode_alerts WHERE id='alert-2'"
      )
    ).attempts
  ).toBe(0);
  await addProfile('c', 'different');
  await enqueue('c', 'different', 4);
  expect((await send('c')).delivered).toBe(1);
  now += 600_001;
  expect((await send('a')).delivered).toBe(2);
  expect((await send('b')).delivered).toBe(1);
}, 30000);
it('retains a sixth-attempt rate limit for future alerts even with no retry pending', async () => {
  const outbound = vi
    .fn()
    .mockResolvedValueOnce(limited())
    .mockImplementation(async () => ok());
  vi.stubGlobal('fetch', outbound);
  await enqueue('a', 'first', 1, 5);
  expect((await send('a')).abandoned).toBe(1);
  await enqueue('a', 'first', 2);
  now += 120_000;
  await send('a');
  expect(outbound).toHaveBeenCalledTimes(1);
  expect(
    (await db.one("SELECT discord_due FROM episode_alerts WHERE id='alert-1'"))
      .discord_due
  ).toBeNull();
  now += 480_001;
  expect((await send('a')).delivered).toBe(1);
}, 30000);
it('honors a global 429 across different personal webhook destinations', async () => {
  const outbound = vi
    .fn()
    .mockResolvedValueOnce(limited(true))
    .mockImplementation(async () => ok());
  vi.stubGlobal('fetch', outbound);
  await enqueue('a', 'first', 1);
  await send('a');
  await addProfile('c', 'different');
  await enqueue('c', 'different', 2);
  await send('c');
  expect(outbound).toHaveBeenCalledTimes(1);
  now += 600_001;
  expect((await send('c')).delivered).toBe(1);
}, 30000);
it('uses the fractional retry and global scope from a Discord JSON response without headers', async () => {
  const outbound = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({ global: true, retry_after: 600.5 }, { status: 429 })
    )
    .mockImplementation(async () => ok());
  vi.stubGlobal('fetch', outbound);
  await enqueue('a', 'first', 1);
  await send('a');
  await addProfile('c', 'different');
  await enqueue('c', 'different', 2);
  now += 600_499;
  await send('c');
  expect(outbound).toHaveBeenCalledTimes(1);
  now += 1;
  expect((await send('c')).delivered).toBe(1);
}, 30000);
it('emits a personal episode card through the real delivery worker', async () => {
  const outbound = vi.fn(
    async (_url: Parameters<typeof fetch>[0], _init?: RequestInit) => ok()
  );
  vi.stubGlobal('fetch', outbound);
  await enqueue('a', 'first', 12);
  const title = 'Example · S1E2';
  const body = 'S2E12 · 1080p · Brazilian Portuguese';
  await db.exec('UPDATE episode_alerts SET title=?, body=? WHERE id=?', [
    title,
    body,
    'alert-12',
  ]);
  expect((await send('a')).delivered).toBe(1);
  const payload = JSON.parse(String(outbound.mock.calls[0][1]!.body));
  expect(payload.allowed_mentions).toEqual({ parse: [] });
  expect(payload.embeds).toHaveLength(1);
  const embed = payload.embeds[0];
  expect(embed.url).toBe(
    'https://example.invalid/jellyfin/web/#/item/' + episode(12)
  );
  expect(embed.title).toBe(title);
  expect(embed.description).toContain(body);
  expect(embed.description).not.toMatch(/temporada 1|episódio de série/i);
  expect(embed.author?.name).toMatch(/alerta de episódio/i);
  expect(embed.author?.name).not.toMatch(/novidades|24 horas/i);
  expect(embed.footer?.text).toMatch(/série acompanhada/i);
  await historyIdle();
  const receipt = await db.one(
    'SELECT kind,state,http_status,item_count FROM notification_history'
  );
  expect(receipt.kind).toBe('episode');
  expect(receipt.state).toBe('confirmed');
  expect(Number(receipt.http_status)).toBe(200);
  expect(Number(receipt.item_count)).toBe(1);
  expect((await send('a')).delivered).toBe(0);
  expect(outbound).toHaveBeenCalledTimes(1);
}, 30000);

it('returns a claimed delivery to its original due date when access is suspended mid-read', async () => {
  const outbound = vi.fn(async () => ok());
  vi.stubGlobal('fetch', outbound);
  await enqueue('a', 'first', 1, 2);
  const get = db.one.bind(db);
  const spy = vi.spyOn(db, 'one').mockImplementation(async (...args) => {
    const result = await get(...args);
    vi.mocked(viewerDenial).mockReturnValue('blocked');
    return result;
  });
  const result = await send('a');
  spy.mockRestore();
  expect(outbound).toHaveBeenCalledTimes(0);
  expect(result.abandoned + result.delivered + result.retries).toBe(0);
  const row = await db.one(
    "SELECT discord_due,discord_attempts FROM episode_alerts WHERE id='alert-1'"
  );
  expect(Number(row.discord_due)).toBe(now);
  expect(Number(row.discord_attempts)).toBe(2);
  vi.mocked(viewerDenial).mockImplementation((_uuid, profile) =>
    profile === 'a' ? 'maintenance' : null
  );
  await send('a');
  expect(outbound).toHaveBeenCalledTimes(0);
  await addProfile('c', 'different');
  await enqueue('c', 'different', 2);
  expect((await send('c')).delivered).toBe(1);
  vi.mocked(viewerDenial).mockReturnValue(null);
  expect((await send('a')).delivered).toBe(1);
}, 30000);
it('does not send a stale opt-in when the webhook or queue row changes during lookup', async () => {
  const outbound = vi.fn(async () => ok());
  vi.stubGlobal('fetch', outbound);
  const get = db.maybeOne.bind(db);
  for (const [i, replacement] of ['different', null].entries()) {
    await db.exec(
      "UPDATE episode_preferences SET webhook='first' WHERE uuid='viewer' AND profile='a'"
    );
    await enqueue('a', 'first', i + 1);
    const spy = vi.spyOn(db, 'maybeOne').mockImplementation(async (...args) => {
      const result = await get(...args);
      await db.exec(
        "UPDATE episode_preferences SET webhook=? WHERE uuid='viewer' AND profile='a'",
        [replacement]
      );
      return result;
    });
    await send('a');
    spy.mockRestore();
    expect(outbound).toHaveBeenCalledTimes(0);
    const row = await db.one(
      'SELECT discord_due,discord_attempts FROM episode_alerts WHERE id=?',
      ['alert-' + (i + 1)]
    );
    expect(row.discord_due).toBeNull();
    expect(Number(row.discord_attempts)).toBe(0);
  }
  await db.exec(
    "UPDATE episode_preferences SET webhook='first' WHERE uuid='viewer' AND profile='a'"
  );
  await enqueue('a', 'first', 3);
  const spy = vi.spyOn(db, 'maybeOne').mockImplementation(async (...args) => {
    const result = await get(...args);
    await db.tx(async (tx) => {
      await tx.exec(
        "UPDATE viewer_interests SET followed=NULL WHERE uuid='viewer' AND profile='a'"
      );
      await tx.exec(
        "DELETE FROM episode_alerts WHERE uuid='viewer' AND profile='a'"
      );
    });
    return result;
  });
  await send('a');
  spy.mockRestore();
  expect(outbound).toHaveBeenCalledTimes(0);
}, 30000);

it.skipIf(!process.env.VENARYO_EPISODE_TEST_PG_SOCKET)(
  'a PostgreSQL ledger lock cannot delay or duplicate a delivery or a 429 queue update',
  async () => {
    const held = Promise.withResolvers<void>(),
      release = Promise.withResolvers<void>();
    const lock = db.tx(async (tx) => {
      await tx.exec('LOCK TABLE notification_history IN ACCESS EXCLUSIVE MODE');
      held.resolve();
      await release.promise;
    });
    const outbound = vi
      .fn()
      .mockResolvedValueOnce(ok())
      .mockResolvedValueOnce(limited());
    vi.stubGlobal('fetch', outbound);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await held.promise;
      await enqueue('a', 'first', 21);
      await enqueue('a', 'first', 22);
      // Both rows are due while the observer cannot access its private table.
      const result = await Promise.race([
        send('a'),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error('worker waited for notification history')),
            3000
          );
        }),
      ]);
      expect(result.delivered).toBe(1);
      expect(result.retries).toBe(1);
      expect(outbound).toHaveBeenCalledTimes(2);
      const rows = await db.query<{
        id: string;
        discord_due: number | string | null;
        discord_attempts: number | string;
      }>(
        'SELECT id,discord_due,discord_attempts FROM episode_alerts ORDER BY id'
      );
      expect(rows[0].discord_due).toBeNull();
      expect(Number(rows[0].discord_attempts)).toBe(1);
      expect(Number(rows[1].discord_due)).toBe(now + 600_000);
      expect(Number(rows[1].discord_attempts)).toBe(1);
      // The history transaction times out locally; its lock does not affect
      // the live queue or a later check for already-delivered episodes.
      await historyIdle();
      await send('a');
      expect(outbound).toHaveBeenCalledTimes(2);
    } finally {
      clearTimeout(timer);
      release.resolve();
      await lock;
    }
    const { NotificationHistoryRepository } = await import('@aiostreams/core');
    const status = await NotificationHistoryRepository.list({
      days: 1,
      limit: 10,
    });
    expect(status.writeFailures).toBeGreaterThan(0);
  },
  30000
);
