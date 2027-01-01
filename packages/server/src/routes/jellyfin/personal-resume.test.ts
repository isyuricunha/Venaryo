import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Response } from 'express';
import {
  closeDb,
  getWatchStateProvider,
  initialiseConfig,
  initDb,
  itemKeyFor,
  WatchStateRepository,
  type ContentDescriptor,
  type ContentRef,
  type WatchKind,
  type WatchStateRow,
  type WatchScope,
} from '@aiostreams/core';
import type { JellyfinRequestContext } from './context.js';

const metadata = vi.hoisted(() => {
  vi.stubEnv('BASE_URL', 'http://localhost:3000');
  vi.stubEnv('SECRET_KEY', '0'.repeat(64));
  return { aliases: vi.fn() };
});
vi.mock('./resolve.js', () => ({ catalogStateAliases: metadata.aliases }));
// Opaque fixture IDs have no external crosswalk. No provider or media access.
vi.mock('../../../../core/dist/watch-state/canonical.js', async () => {
  const base = new URL('../../../../core/dist/', import.meta.url).pathname;
  const { itemKeyFor } = await import(base + 'watch-state/types.js');
  return {
    matchKeysFor: async (refs: ContentRef[]) =>
      new Map(refs.map((r) => [itemKeyFor(r), null])),
    matchKeyFor: async () => null,
  };
});

// Load the actual DB/provider/lookup layers, not the unrelated streaming
// presets, live catalog or playback services from the aggregate core export.
vi.mock('@aiostreams/core', async () => {
  const base = new URL('../../../../core/dist/', import.meta.url).pathname;
  const config = await import(base + 'config/index.js');
  const repo = await import(base + 'db/repositories/watch-state.js');
  const { LocalWatchStateProvider } = await import(
    base + 'watch-state/local-provider.js'
  );
  const provider = new LocalWatchStateProvider();
  return {
    ...config,
    ...repo,
    ...(await import(base + 'db/db.js')),
    ...(await import(base + 'watch-state/types.js')),
    ...(await import(base + 'watch-state/lookup.js')),
    descriptorForWatchRow: (r: WatchStateRow) =>
      r.kind === 'episode'
        ? {
            k: 'episode',
            t: r.mediaType,
            i: r.baseId,
            s: r.season,
            e: r.episode,
            v: r.videoId,
          }
        : { k: 'movie', t: r.mediaType, i: r.baseId },
    getWatchStateProvider: () => provider,
  };
});
vi.mock('./items.js', () => ({
  contentRefOf: (d: ContentDescriptor): ContentRef =>
    d.k === 'episode'
      ? {
          kind: 'episode',
          type: d.t,
          baseId: d.i,
          season: d.s,
          episode: d.e,
          videoId: d.v,
        }
      : { kind: 'movie', type: d.t, baseId: d.i },
}));

import { personalResumeRows, readResumePage } from './personal-resume.js';

const owner = { uuid: 'test-account', profile: 'self' };
const other = { uuid: 'test-account', profile: 'other' };
const guest = { uuid: 'guest-account', profile: 'self' };
const ctx = (watch: WatchScope) =>
  ({ watch, scope: () => 'test-catalog' }) as JellyfinRequestContext;
const meta = (baseId: string, season: number, episode: number) => ({
  k: 'episode' as const,
  t: 'series',
  i: baseId,
  s: season,
  e: episode,
  v: baseId + '#' + season + '.' + episode,
});
const ref = (d: ReturnType<typeof meta>): ContentRef => ({
  kind: 'episode',
  type: d.t,
  baseId: d.i,
  season: d.s,
  episode: d.e,
  videoId: d.v,
});
async function seed(
  watch: WatchScope,
  r: ContentRef,
  sortAt: number,
  positionMs: number
) {
  await WatchStateRepository.upsert(
    watch,
    { ...r, itemKey: itemKeyFor(r), mediaType: r.type },
    {
      lastPlayedAt: sortAt,
      positionMs,
      played: !positionMs,
      durationMs: 900_000,
    }
  );
}
const editions = Array.from({ length: 12 }, (_, i) =>
  meta('edition-' + i, 2, 4)
);
const done = meta('complete-edition', 1, 3);
const stale = meta('old-edition', 1, 3);
const otherEpisode = meta('edition-0', 1, 4);
const otherTitle = meta('unrelated', 2, 4);
let dir: string;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'venaryo-personal-resume-'));
  const db = await initDb('sqlite://' + join(dir, 'private.sqlite'));
  await initialiseConfig();
  for (const account of [owner.uuid, guest.uuid, 'fixture-cursor'])
    await db.exec(
      "INSERT INTO users(uuid,password_hash,config,config_salt) VALUES (?,'x','{}','x')",
      [account]
    );
  const groups = [editions, [done, stale]];
  metadata.aliases.mockImplementation(async (_ctx, d: ContentDescriptor) => {
    if (d.k !== 'episode') return;
    const group = groups.find((g) => g.some((m) => m.v === d.v));
    if (group) return { representative: group[0], aliases: group };
  });
  for (const [i, d] of editions.entries())
    await seed(owner, ref(d), 200 - i, 50_000 + i);
  await seed(owner, ref(stale), 250, 80_000);
  await seed(owner, ref(done), 300, 0);
  await seed(owner, ref(otherEpisode), 100, 20_000);
  await seed(owner, ref(otherTitle), 90, 1_234);
  await seed(other, ref(stale), 400, 42_000);
  await seed(guest, ref(done), 500, 99_000);
});
afterAll(async () => {
  await closeDb();
  if (dir) await rm(dir, { recursive: true, force: true });
});

it('fills the requested page with distinct proven episodes; newer completed editions stay off Resume', async () => {
  const p = getWatchStateProvider();
  const reads = vi.spyOn(p, 'listResume');
  try {
    const rows = await personalResumeRows(ctx(owner), 3, ['episode']);
    expect(rows.map((r) => [r.videoId, r.positionMs])).toEqual([
      [editions[0].v, 50_000],
      [otherEpisode.v, 20_000],
      [otherTitle.v, 1_234],
    ]);
    expect(reads.mock.calls.length).toBeGreaterThan(1);
    expect(reads.mock.calls[0][3]).toBeUndefined();
    expect(reads.mock.calls[1][3]?.itemKey).toEqual(expect.any(String));
    expect(
      (await personalResumeRows(ctx(owner), 2, ['episode'])).map(
        (r) => r.videoId
      )
    ).toEqual([editions[0].v, otherEpisode.v]);
  } finally {
    reads.mockRestore();
  }
});

it('never hides progress because a sibling profile or another account finished the episode', async () => {
  expect(
    (await personalResumeRows(ctx(other), 2, ['episode'])).map(
      (r) => r.positionMs
    )
  ).toEqual([42_000]);
  expect(
    (await personalResumeRows(ctx(guest), 2, ['episode'])).map(
      (r) => r.positionMs
    )
  ).toEqual([99_000]);
});

it('paginates equal timestamps by concrete key and applies media kind before LIMIT', async () => {
  const scope = { uuid: 'fixture-cursor', profile: 'self' };
  for (let i = 0; i < 34; i++)
    await seed(scope, ref(meta('other-type', 1, i + 1)), 200, 8);
  for (const title of ['fixture-a', 'fixture-b', 'fixture-c']) {
    await seed(scope, { kind: 'movie', type: 'movie', baseId: title }, 80, 9);
  }
  const kinds: WatchKind[] = ['movie'];
  const page = await WatchStateRepository.listResume(scope, 2, kinds);
  expect(page.map((r) => r.baseId)).toEqual(['fixture-c', 'fixture-b']);
  const next = await WatchStateRepository.listResume(scope, 2, kinds, page[1]);
  expect(next.map((r) => r.baseId)).toEqual(['fixture-a']);
});

it('keeps the exact import when its incomplete descriptor is not proof of a sibling episode', async () => {
  const watch = { ...owner, profile: 'old-import' };
  await WatchStateRepository.upsert(
    watch,
    {
      itemKey: 'e|raw-history-only',
      kind: 'episode',
      mediaType: 'series',
      baseId: 'legacy-title',
      season: null,
      episode: null,
      videoId: null,
    },
    { positionMs: 9012, lastPlayedAt: 123, origin: 'import' }
  );
  const rows = await personalResumeRows(ctx(watch), 1, ['episode']);
  expect(rows).toMatchObject([
    { itemKey: 'e|raw-history-only', positionMs: 9012, origin: 'import' },
  ]);
});

it('responds with retryable 503, not partial success, and stops starting page reads when time expires', async () => {
  const provider = getWatchStateProvider();
  const pending = Promise.withResolvers<WatchStateRow[]>();
  const read = vi
    .spyOn(provider, 'listResume')
    .mockReturnValueOnce(pending.promise);
  const closed = new AbortController();
  const deadline = new AbortController();
  const res = {
    set: vi.fn().mockReturnThis(),
    status: vi.fn().mockReturnThis(),
    json: vi.fn(),
    headersSent: false,
  };
  try {
    const result = readResumePage(
      ctx(owner),
      50,
      ['episode'],
      res as unknown as Response,
      closed.signal,
      deadline.signal
    );
    expect(read).toHaveBeenCalledTimes(1);
    deadline.abort();
    expect(await result).toBeNull();
    expect(res.status).toHaveBeenCalledWith(503);
    expect(res.set).toHaveBeenCalledWith('Retry-After', '5');
    expect(res.set).toHaveBeenCalledWith('Cache-Control', 'no-store');
    expect(res.json).toHaveBeenCalledWith({
      Message: expect.stringContaining('temporarily'),
    });
    pending.resolve([{} as WatchStateRow]);
    await Promise.resolve();
    expect(read).toHaveBeenCalledTimes(1);
    res.status.mockClear();
    closed.abort();
    expect(
      await readResumePage(
        ctx(owner),
        50,
        ['episode'],
        res as unknown as Response,
        closed.signal
      )
    ).toBeNull();
    expect(res.status).not.toHaveBeenCalled();
    expect(read).toHaveBeenCalledTimes(1);
    read.mockRejectedValueOnce(new Error('database unavailable'));
    await expect(
      readResumePage(
        ctx(owner),
        4,
        ['episode'],
        res as unknown as Response,
        new AbortController().signal
      )
    ).rejects.toThrow('database unavailable');
    expect(res.status).not.toHaveBeenCalled();
  } finally {
    pending.resolve([]);
    read.mockRestore();
  }
});

it('does not lose a resumable title when stored crosswalk and catalog aliases share a timestamp', async () => {
  const watch = { ...owner, profile: 'import-tie' };
  for (const [i, origin] of ['import', 'local'].entries()) {
    const r = ref(editions[i]);
    await WatchStateRepository.upsert(
      watch,
      {
        ...r,
        itemKey: itemKeyFor(r),
        mediaType: r.type,
        matchKey: 'e|common-address',
      },
      {
        positionMs: i ? 22_000 : 10_000,
        lastPlayedAt: 99,
        origin: origin as 'local' | 'import',
      }
    );
  }
  const rows = await personalResumeRows(ctx(watch), 2, ['episode']);
  expect(rows.map((row) => [row.itemKey, row.positionMs, row.origin])).toEqual([
    [itemKeyFor(ref(editions[1])), 22_000, 'local'],
  ]);
});
