import { it, vi, expect } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const state = vi.hoisted(() => ({ folder: '', round: 1, enabled: true }));
vi.mock('@aiostreams/core', () => ({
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
  encodeItemId: () => 'a1' + '1'.repeat(30),
  decryptString: () => ({
    success: true,
    data:
      'https://discord.com/api/webhooks/123456789012345678/' + 'x'.repeat(60),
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
    async getMeta() {
      return {
        data: {
          videos: [
            { season: 1, episode: state.round, released: '2025-01-01' },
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
            },
            {
              id: 'filmMix' + state.round,
              type: 'movie',
              name: 'Mixed film ' + state.round,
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
              { id: 'show', type: 'anime', name: 'Show' },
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
    const body = String(send.mock.calls[1][1].body);
    expect(body).toContain('Movie 2');
    expect(body).toContain('Mixed film 2');
    expect(body).toContain('Series 2');
    expect(body).toContain('Animes');
    expect(body).toContain('Anime 2');
    expect(body).toContain('/jellyfin/web/#/item/');
    expect(body).toContain('embeds');
    expect(body).not.toContain('Movie 1');
    expect(body).toContain('Show · S1E2');
    expect(body).not.toContain('S1E3');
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
