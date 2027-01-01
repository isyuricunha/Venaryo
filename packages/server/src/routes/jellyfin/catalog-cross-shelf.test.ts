import express from 'express';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type {
  CatalogMember,
  CatalogPageProjection,
  JellyfinItem,
  MetaPreview,
} from '@aiostreams/core';
import type { JellyfinRequestContext } from './context.js';

type ItemPage = {
  Items: JellyfinItem[];
  TotalRecordCount: number;
  StartIndex: number;
};

const rows = {
  release: { id: 'fixture:release', type: 'series', name: 'Shared name' },
  root: { id: 'tt0000042', type: 'series', name: 'Shared name' },
  other: { id: 'fixture:other', type: 'series', name: 'Shared name' },
  another: { id: 'fixture:another', type: 'series', name: 'Shared name' },
} satisfies Record<string, MetaPreview>;

vi.mock('@aiostreams/core', async () => {
  vi.stubEnv('BASE_URL', 'https://player.example.test');
  vi.stubEnv('SECRET_KEY', '4'.repeat(64));
  vi.stubEnv('REDIS_URI', '');
  // Use the same compiled ESM graph as the server (see venaryo-header-listing).
  const { createRequire } = await import('node:module');
  const actual = createRequire(import.meta.url)(
    '../../../../core/dist/index.js'
  ) as typeof import('@aiostreams/core');
  return {
    ...actual,
    config: { jellyfin: { maxCatalogItems: 100 } },
    // Independent catalog pages can select different primaries as their
    // scoped identity registry learns a better route to the same work.
    projectCatalogWorks: async (
      scope: string,
      previews: MetaPreview[],
      engine: { withholdProof?: boolean; otherKey?: boolean }
    ) =>
      previews.map((item) => {
        const primary: CatalogMember = {
          type: item.type,
          id: item.id,
          numbering: 'show',
        };
        const work =
          !engine.withholdProof &&
          scope === actual.catalogWorkScope('fixture-scope', 'p') &&
          (item.id === rows.root.id || item.id === rows.release.id)
            ? {
                key: engine.otherKey
                  ? 'series:imdb:tt0000088'
                  : 'series:tmdb:42',
                primary,
                members: [primary],
              }
            : undefined;
        return { item, work };
      }),
    getCatalogPage: async (
      _engine: unknown,
      catalog: { id: string },
      opts: { limit: number; project: CatalogPageProjection }
    ) => {
      const pages: Record<string, MetaPreview[]> = {
        first: [rows.release],
        second: [rows.root],
        third: [rows.other, rows.another],
        fourth: [rows.other],
        empty: [],
        overlap: [rows.root, rows.other],
      };
      return {
        items: (await opts.project(pages[catalog.id]))
          .slice(0, opts.limit)
          .map((r) => r.item),
      };
    },
    rememberedShowEpisodes: async () => null,
    knownCatalogKinds: async () => ['series'],
  };
});
vi.mock('./personal-catalog-groups.js', () => ({
  personalWatchRows: async () => new Map(),
}));
vi.mock('./resolve.js', () => ({}));
vi.mock('./images.js', () => ({}));
vi.mock('./handoff.js', () => ({}));
vi.mock('./search-index.js', () => ({}));
vi.mock('./following.js', () => ({}));
vi.mock('./anime-schedule.js', () => ({}));
vi.mock('../public-title/index.js', () => ({}));
vi.mock('../public-title/catalog.js', () => ({}));
vi.mock('../../middlewares/ratelimit.js', () => ({
  attemptLimiter: () => ({}),
}));
vi.mock('../../discord-membership.js', () => ({}));
vi.mock('../../viewer-access.js', () => ({
  ViewerDenied: class extends Error {},
}));
vi.mock('../../utils/syncUserData.js', () => ({}));
vi.mock('../../utils/variant-context.js', () => ({}));
import router from './library.js';
import {
  catalogProjectionFor,
  firstCatalogListing,
  markProjectedItem,
} from './catalog-work-projection.js';
import { encodeItemId } from '@aiostreams/core';

describe('mixed-library catalog identity', () => {
  let server: ReturnType<ReturnType<typeof express>['listen']>;
  let url: string;
  const id = (p: MetaPreview) =>
    encodeItemId({ k: 'series', t: p.type, i: p.id });
  beforeAll(async () => {
    const app = express()
      .use((req, _res, next) => {
        req.jf = {
          client: { name: 'Test' },
          profile: { id: req.query.Viewer === 'other' ? 'other' : 'p' },
          scope: () => 'fixture-scope',
          build: { serverId: 'test', listVersions: false },
          userData: {},
          engine: async () => ({}),
          metas: new Map(),
          leafEvidence: async () => undefined,
          views: async () =>
            (req.query.Layout === 'overlap'
              ? ['first', 'empty', 'empty', 'empty', 'overlap']
              : ['first', 'second', 'third', 'fourth']
            ).map((id) => ({
              id,
              catalog: { id, type: 'series', name: id },
            })),
        } as unknown as JellyfinRequestContext;
        next();
      })
      .use(router);
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  });
  afterAll(
    () =>
      new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve()))
      )
  );
  const get = async <T>(path: string): Promise<T> => {
    const res = await fetch(url + path);
    const data = await res.json();
    expect(res.status, JSON.stringify(data)).toBe(200);
    return data as T;
  };
  it('keeps fetching distinct Latest titles when the same title changes representative', async () => {
    const data = await get<JellyfinItem[]>(
      '/Items/Latest?Limit=2&IncludeItemTypes=Series'
    );
    expect(data).toHaveLength(2);
    expect([id(rows.root), id(rows.release)]).toContain(data[0].Id);
    expect(data[1].Id).toBe(id(rows.other));
    expect(data[0]).not.toHaveProperty('_aio');
  });
  it('counts a proved work once before applying the recursive crawl offset', async () => {
    const page = await get<ItemPage>(
      '/Items?Recursive=true&StartIndex=1&Limit=1&IncludeItemTypes=Series'
    );
    expect(page.Items.map((i) => i.Id)).toEqual([id(rows.other)]);
    expect(page.StartIndex).toBe(1);
  });
  it('keeps separate unproved same-name titles and still collapses exact repeats', async () => {
    const data = await get<JellyfinItem[]>('/Items/Latest?Limit=20');
    expect(data.slice(1).map((i) => i.Id)).toEqual([
      id(rows.other),
      id(rows.another),
    ]);
    const page = await get<ItemPage>('/Items?Recursive=true&Limit=20');
    expect(page.TotalRecordCount).toBe(3);
  });
  it('does not reuse a proved key from a different viewer even for the same raw preview objects', async () => {
    await get<JellyfinItem[]>('/Items/Latest?Limit=20');
    const data = await get<JellyfinItem[]>(
      '/Items/Latest?Limit=20&Viewer=other'
    );
    expect(data.map((i) => i.Id)).toEqual(
      [rows.release, rows.root, rows.other, rows.another].map(id)
    );
  });
  it('does not shorten later library windows when their first title is a duplicate', async () => {
    const page = await get<ItemPage>(
      '/Items?Recursive=true&StartIndex=1&Limit=1&Layout=overlap'
    );
    expect(page.Items.map((i) => i.Id)).toEqual([id(rows.other)]);
  });

  it('keeps proof scoped to each exact projection snapshot, including after conflicting or absent evidence', async () => {
    const engine = { withholdProof: false, otherKey: false };
    const ctx = {
      engine: async () => engine,
      scope: () => 'fixture-scope',
      profile: { id: 'p' },
    } as unknown as JellyfinRequestContext;
    const project = catalogProjectionFor(ctx);
    const [first] = await project([rows.release]);
    engine.otherKey = true;
    const [changed] = await project([rows.release]);
    const [distinct] = await project([rows.root]);
    engine.withholdProof = true;
    const [unknown] = await project([rows.release]);
    const dto = (preview: MetaPreview) =>
      markProjectedItem(ctx, preview, {
        Id: id(preview),
        Type: 'Series',
      } as JellyfinItem);
    const seen = firstCatalogListing();
    expect(seen(dto(first.item))).toBe(true);
    expect(seen(dto(changed.item))).toBe(false); // exact same public ID
    expect(seen(dto(distinct.item))).toBe(true); // not swallowed by conflicting proof
    const seenOther = firstCatalogListing();
    expect(seenOther(dto(distinct.item))).toBe(true);
    expect(seenOther(dto(unknown.item))).toBe(true); // no stale proof attached
  });
});
