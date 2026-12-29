import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { expect, it, vi } from 'vitest';
import reviews from './reviews.js';

const transport = vi.hoisted(() => ({ request: vi.fn(), translate: vi.fn() }));
vi.mock('@vitalets/google-translate-api', () => ({
  translate: transport.translate,
}));
vi.mock('@aiostreams/core', () => ({
  Cache: {
    getInstance: () => {
      const values = new Map<string, unknown>();
      return {
        get: async (k: string) => values.get(k),
        set: async (k: string, v: unknown) => {
          values.set(k, v);
        },
      };
    },
  },
  config: { metadata: { trakt: { clientId: 'fixture' } } },
  makeRequest: transport.request,
  readBodyCapped: async (r: Response) => Buffer.from(await r.arrayBuffer()),
  parseRetryAfter: (v: string | null) => (v == null ? undefined : Number(v)),
  RateLimitedError: class extends Error {},
}));
// Only identity resolution and the provider transports are substituted. The
// real HTTP router, page cache, revision check and translation gate run together.
vi.mock('./context.js', () => ({
  jf:
    (
      handler: (
        req: express.Request,
        res: express.Response,
        ctx: {
          userId: string;
          userData: object;
        }
      ) => Promise<unknown>
    ): express.RequestHandler =>
    (req, res, next) =>
      handler(req, res, {
        userId: req.get('x-test-viewer') ?? 'viewer',
        userData: {},
      }).catch(next),
}));
const row = (id: number, text: string) => ({
  id,
  comment: text,
  review: true,
  user: { username: 'Reader' },
  spoiler: id === 1,
  created_at: '2026-01-01',
});
type Page = {
  items: { id: string; revision: string; spoiler: boolean }[];
  more: boolean;
};

it('serves shared pages, rejects revisions from other pages, and exposes provider backoff over HTTP', async () => {
  const app = express().use(express.json()).use('/Venaryo/Reviews', reviews);
  const server = app.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const url =
      'http://127.0.0.1:' +
      (server.address() as AddressInfo).port +
      '/Venaryo/Reviews';
    const page = (n: number, id = 71) =>
      '?source=trakt&kind=movie&id=' + id + '&page=' + n;
    const get = (n: number, viewer = 'reader', id = 71) =>
      fetch(url + page(n, id), { headers: { 'x-test-viewer': viewer } });
    const post = (n: number, revision: string) =>
      fetch(url + '/Translation' + page(n), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ revision, language: 'pt', preview: true }),
      });
    transport.request.mockImplementation(async (input: string) => {
      const n = Number(new URL(input).searchParams.get('page'));
      return Response.json(
        [row(n, n === 1 ? 'First review' : 'Second review')],
        { headers: { 'x-pagination-page-count': '2' } }
      );
    });
    transport.translate.mockResolvedValue({
      text: 'Em português.',
      raw: { src: 'en' },
    });
    const people = await Promise.all(
      Array.from({ length: 12 }, (_, i) => get(1, 'reader' + i))
    );
    for (const person of people) {
      expect(person.status).toBe(200);
      expect(person.headers.get('cache-control')).toContain('no-store');
    }
    const [first] = await Promise.all(
      people.map((r) => r.json() as Promise<Page>)
    );
    expect(first).toMatchObject({
      more: true,
      items: [{ id: '1', spoiler: true }],
    });
    expect(transport.request).toHaveBeenCalledTimes(1);
    const second = (await (await get(2)).json()) as Page;
    expect(second).toMatchObject({
      more: false,
      items: [{ id: '2', spoiler: false }],
    });
    expect(transport.request).toHaveBeenCalledTimes(2);
    const revision = first!.items[0]!.revision;
    expect((await post(2, revision)).status).toBe(404);
    expect(transport.translate).not.toHaveBeenCalled();
    const answers = await Promise.all(
      Array.from({ length: 6 }, () => post(1, revision))
    );
    expect(await Promise.all(answers.map((r) => r.json()))).toEqual(
      Array(6).fill({ text: 'Em português.' })
    );
    expect(transport.translate).toHaveBeenCalledTimes(1);
    transport.request
      .mockClear()
      .mockImplementation(
        async () =>
          new Response(null, { status: 429, headers: { 'retry-after': '20' } })
      );
    for (const viewer of ['A', 'B']) {
      const r = await get(1, viewer, 72);
      expect(r.status).toBe(503);
      const retry = Number(r.headers.get('retry-after'));
      expect(retry).toBeGreaterThan(0);
      expect(retry).toBeLessThanOrEqual(20);
      expect(await r.json()).not.toHaveProperty('items');
    }
    expect(transport.request).toHaveBeenCalledTimes(1);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) =>
      server.close((e) => (e ? reject(e) : resolve()))
    );
  }
});
