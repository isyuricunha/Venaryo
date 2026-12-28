import { it, vi, expect } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hash, type Snapshot } from './catalog-digest.js';
const state = vi.hoisted(() => ({
  folder: '',
  round: 1,
  enabled: true,
  extraShelves: 0,
  multi: false,
}));
vi.mock('@aiostreams/core', async () => ({
  ...(await import('@aiostreams/core/dist/jellyfin/release-date.js')),
  config: {
    bootstrap: { baseUrl: 'https://example.com' },
    mail: { inheritFromUuid: 'fixture' },
    jellyfin: {
      catalogHook: 'encrypted',
      get notifyCatalogs() {
        return state.enabled;
      },
      maintenance: false,
    },
  },
  flushPendingIds: async () => {},
  encodeItemId: () => 'a1' + '1'.repeat(30),
  decryptString: (token: string) => ({
    success: true,
    data:
      'https://discord.com/api/webhooks/123456789012345678/' +
      'x'.repeat(60) +
      (token === 'encrypted' && state.multi
        ? '\nhttps://discord.com/api/webhooks/123456789012345679/' +
          'y'.repeat(60)
        : ''),
  }),
  ConfigProfileRepository: {
    secretForUuid: async () => ({ encryptedPassword: 'opaque' }),
  },
  UserRepository: { getUser: async () => ({}) },
  assertConfigAccessKey: () => {},
  getDataFolder: () => state.folder,
  AIOStreams: class {
    async initialise() {
      return this;
    }
    async getMeta(_type: string, id: string) {
      if (id === 'alias' && state.round === 2)
        return {
          data: {
            videos: [
              {
                season: 0,
                episode: 2,
                released: new Date(Date.now() - 1000).toISOString(),
              },
            ],
          },
        };
      return {
        data: {
          videos: [
            {
              season: 1,
              episode: state.round,
              title: 'O início'.normalize('NFD'),
              released:
                state.round === 2 && id === 'show'
                  ? new Date(Date.now() - 1000).toISOString()
                  : '2025-01-01',
            },
            ...(state.round === 2
              ? [
                  {
                    season: 0,
                    episode: 136,
                    released: new Date().toISOString(),
                  },
                  { season: 1, episode: 129, released: '2025-01-02' },
                  { season: 1, episode: 132, available: true },
                ]
              : []),
            { season: 1, episode: 3, released: '2099-01-01' },
          ],
        },
      };
    }
  },
  exposedCatalogs: () => [
    { id: 'mix', name: 'Lançamentos e Estreias', type: 'mixed' },
    { id: 'film', name: 'Filmes recentes', type: 'movie' },
    { id: 'anime', name: 'Novos episódios', type: 'anime' },
    ...Array.from({ length: state.extraShelves }, (_, i) => ({
      id: 'rotation-' + i,
      name: 'Recent movies ' + i,
      type: 'movie',
    })),
  ],
  limitedCatalog: (_uuid: string, fn: () => unknown) => fn(),
  getCatalogPage: async (_: unknown, c: { type: string }) => ({
    items:
      c.type === 'mixed'
        ? [
            {
              id: 'new' + state.round,
              type: 'series',
              name: 'Series ' + state.round,
              released:
                state.round === 2
                  ? new Date(Date.now() - 1000).toISOString()
                  : undefined,
            },
            {
              id: 'filmMix' + state.round,
              type: 'movie',
              name: 'Início'.normalize('NFD') + ' ' + state.round,
            },
          ]
        : c.type === 'movie'
          ? [
              {
                id: 'movie' + state.round,
                type: 'movie',
                name: 'Movie ' + state.round,
              },
            ]
          : [
              { id: 'show', type: 'anime', name: 'Ação'.normalize('NFD') },
              { id: 'alias', type: 'anime', name: 'Ação'.normalize('NFD') },
              {
                id: 'anime' + state.round,
                type: 'series',
                name: 'Anime ' + state.round,
              },
            ],
  }),
}));
import { checkCatalogs, notificationStatus } from './catalog-alerts.js';
it('baselines, retries a failed delivery, then persists only delivered updates', async () => {
  state.folder = await mkdtemp(join(tmpdir(), 'venaryo-alerts-'));
  const send = vi
    .fn(
      async (_url: string, _init: RequestInit) =>
        new Response(null, { status: 204 })
    )
    .mockResolvedValueOnce(new Response(null, { status: 429 }));
  vi.stubGlobal('fetch', send);
  try {
    await checkCatalogs();
    expect(send).not.toHaveBeenCalled();
    state.round = 2;
    await checkCatalogs();
    expect(notificationStatus()).toContain('Discord HTTP 429');
    await checkCatalogs();
    expect(notificationStatus()).toContain('last delivery: 20');
    await checkCatalogs();
    expect(send).toHaveBeenCalledTimes(2);
    const { embeds } = JSON.parse(String(send.mock.calls[1][1].body)) as {
      embeds: { title: string; description: string; url?: string }[];
    };
    // One card per title: no baseline replay, stale episode, special, future
    // episode, unknown air date, or second copy via the anime alias shelf.
    expect(embeds.map((e) => e.title).sort()).toEqual([
      'Ação',
      'Início 2',
      'Movie 2',
      'Series 2',
    ]);
    const byTitle = (title: string) => embeds.find((e) => e.title === title)!;
    expect(byTitle('Movie 2').description).toMatch(/filme/i);
    expect(byTitle('Início 2').description).toMatch(/filme/i);
    expect(byTitle('Series 2').description).toMatch(/série/i);
    const episode = byTitle('Ação');
    expect(episode.description).toMatch(/anime/i);
    expect(episode.description).toContain('O início');
    expect(episode.description).toMatch(/Temporada 1\b/);
    expect(episode.description).toMatch(/Episódio 2\b/);
    expect(episode.description).not.toMatch(
      /(?:Temporada 0|Episódio (?:3|129|132|136))\b/
    );
    for (const e of embeds) {
      expect([e.url, e.description].join(' ')).toContain(
        '/jellyfin/web/#/item/'
      );
    }
    // Display normalization must not invalidate existing snapshot/alias keys
    // or cause the same NFD entry to be announced after an upgrade.
    const snapshot = JSON.parse(
      await readFile(join(state.folder, 'venaryo-catalog-alerts.json'), 'utf8')
    ) as Snapshot;
    const legacySeriesKey = hash('series:ac a o');
    expect(snapshot.seen).toContain(legacySeriesKey);
    expect(snapshot.seen).toContain(hash(legacySeriesKey + ':S1E2'));
    expect(snapshot.seen).not.toContain(hash('series:ação'));
    await checkCatalogs();
    expect(send).toHaveBeenCalledTimes(2);
    state.enabled = false;
    state.round = 3;
    await checkCatalogs();
    expect(send).toHaveBeenCalledTimes(2);
  } finally {
    vi.unstubAllGlobals();
    await rm(state.folder, { recursive: true, force: true });
  }
});

import { recentReleases } from './catalog-alerts.js';
it('excludes unknown dates, future releases and old entries from the rolling recap', () => {
  const now = Date.now();
  const rows = [
    now - 86400000,
    now - 86399999,
    now,
    now + 1,
    undefined,
    NaN,
  ].map((released, i) => ({ released, id: String(i), line: 'Title' }));
  expect(
    recentReleases(
      new Map([
        ['one', rows],
        ['duplicate', rows],
      ]),
      now
    ).map((e) => e.id)
  ).toEqual(['1', '2']);
});

it('scans every shelf for a recap without consuming the next scheduled batch', async () => {
  const previous = { ...state };
  state.folder = await mkdtemp(join(tmpdir(), 'venaryo-alert-rotation-'));
  state.enabled = true;
  state.extraShelves = 21;
  state.round = 1;
  const page = vi.spyOn(await import('@aiostreams/core'), 'getCatalogPage');
  const readIds = () => page.mock.calls.map(([, shelf]) => shelf.id);
  const send = vi.fn(() => {
    throw Error('No notification should be sent');
  });
  vi.stubGlobal('fetch', send);
  try {
    await checkCatalogs();
    const first = readIds();
    expect(first).toHaveLength(12);
    page.mockClear();

    expect(await checkCatalogs(true)).toMatchObject({ count: 0 });
    const full = readIds();
    expect(new Set(full).size).toBe(24);
    expect(first).toEqual(full.slice(0, 12));
    page.mockClear();

    await checkCatalogs();
    expect(readIds()).toEqual(full.slice(12));
    expect(send).not.toHaveBeenCalled();
  } finally {
    page.mockRestore();
    vi.unstubAllGlobals();
    const folder = state.folder;
    Object.assign(state, previous);
    await rm(folder, { recursive: true, force: true });
  }
});

it('retries only the destination which rejected a delivery', async () => {
  const prev = { ...state };
  state.folder = await mkdtemp(join(tmpdir(), 'venaryo-destinations-'));
  Object.assign(state, {
    enabled: true,
    round: 1,
    multi: true,
    extraShelves: 0,
  });
  const send = vi
    .fn(async (_url: string) => new Response(null, { status: 204 }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(new Response(null, { status: 429 }));
  vi.stubGlobal('fetch', send);
  try {
    await checkCatalogs();
    state.round = 2;
    await checkCatalogs();
    expect(send).toHaveBeenCalledTimes(2);
    expect(notificationStatus()).toContain('429');
    await checkCatalogs();
    await checkCatalogs();
    expect(send).toHaveBeenCalledTimes(3);
    expect(send.mock.calls[0][0]).not.toEqual(send.mock.calls[1][0]);
    expect(send.mock.calls[2][0]).toEqual(send.mock.calls[1][0]);
  } finally {
    vi.unstubAllGlobals();
    await rm(state.folder, { recursive: true, force: true });
    Object.assign(state, prev);
  }
});
