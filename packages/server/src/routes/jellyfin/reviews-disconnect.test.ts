import { createHash } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { expect, it, vi } from 'vitest';
import { once } from 'node:events';

const observed = vi.hoisted(() => ({
  began: Promise.withResolvers<void>(),
  cancelled: Promise.withResolvers<void>(),
  viewer: '',
}));

vi.mock('@aiostreams/core', () => ({
  Cache: {
    getInstance: () => {
      const values = new Map();
      return {
        get: async (k: string) => values.get(k),
        set: async (k: string, v: unknown) => {
          values.set(k, v);
        },
      };
    },
  },
  config: { metadata: { trakt: { clientId: 'fixture' } } },
  makeRequest: async () =>
    Response.json([
      {
        id: 1,
        user: { username: 'Fixture' },
        created_at: '2026-01-01',
        review: true,
        spoiler: false,
        comment: 'Local sample',
        user_rating: null,
      },
    ]),
  readBodyCapped: async (r: Response) => Buffer.from(await r.arrayBuffer()),
  RateLimitedError: Error,
}));
vi.mock('./context.js', () => ({
  jf:
    (
      handler: (
        req: express.Request,
        res: express.Response,
        ctx: { userId: string; userData: object }
      ) => Promise<unknown>
    ) =>
    (req: express.Request, res: express.Response, next: express.NextFunction) =>
      Promise.resolve(
        handler(req, res, { userId: 'local-profile', userData: {} })
      ).catch(next),
}));
vi.mock('./review-translation.js', async (original) => {
  const actual = await original<typeof import('./review-translation.js')>();
  return {
    ...actual,
    reviewTranslator: (
      store: Parameters<typeof actual.reviewTranslator>[0]
    ) => {
      const translate = actual.reviewTranslator(
        store,
        async (_text, _language, signal) => {
          observed.began.resolve();
          return new Promise<string>((_, reject) => {
            signal.addEventListener(
              'abort',
              () => {
                observed.cancelled.resolve();
                reject(signal.reason);
              },
              { once: true }
            );
          });
        }
      );
      return (...args: Parameters<typeof translate>) => {
        observed.viewer = args[2]?.viewer ?? '';
        return translate(...args);
      };
    },
  };
});
import reviews from './reviews.js';

it('releases translation work when the last actual HTTP client leaves and admits it as the authenticated profile', async () => {
  const app = express();
  app.use(express.json()).use('/Venaryo/Reviews', reviews);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address() as AddressInfo;
  const controller = new AbortController();
  try {
    const response = fetch(
      `http://127.0.0.1:${address.port}/Venaryo/Reviews/Translation?kind=movie&source=trakt&id=1&page=1`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          revision: createHash('sha256').update('Local sample').digest('hex'),
          language: 'pt',
          preview: true,
        }),
      }
    ).catch(() => undefined);
    await observed.began.promise;
    expect(observed.viewer).toBe('local-profile');
    controller.abort();
    await Promise.all([observed.cancelled.promise, response]);
  } finally {
    controller.abort();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
