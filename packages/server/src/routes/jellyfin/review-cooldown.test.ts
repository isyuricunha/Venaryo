import express from 'express';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { expect, it, vi } from 'vitest';
import { RateLimitedError, TMDBLookupHttpError } from '@aiostreams/core';

const mocks = vi.hoisted(() => ({
  find: vi.fn(),
  read: vi.fn(),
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
  config: { metadata: { tmdb: {}, trakt: {} } },
  IdParser: { parse: (value: string, kind: string) => ({ value, kind }) },
  tmdbFor: () => ({ findTmdbId: mocks.find, getReviewsResponse: mocks.read }),
  // Same transport / lookup error contracts, without any upstream credentials.
  RateLimitedError: class extends Error {
    constructor(readonly retryAfterSeconds: number) {
      super('throttled');
    }
  },
  TMDBLookupHttpError: class extends Error {
    constructor(
      readonly status: number,
      readonly retryAfter: string | null
    ) {
      super('lookup failed');
    }
  },
  parseRetryAfter: (value: string | null) =>
    value !== null ? Number(value) : undefined,
}));
vi.mock('./context.js', () => ({
  jf:
    (
      handler: (
        req: express.Request,
        res: express.Response,
        ctx: unknown
      ) => Promise<unknown>
    ) =>
    (req: express.Request, res: express.Response, next: express.NextFunction) =>
      Promise.resolve(
        handler(req, res, {
          userId: 'fixture',
          userData: { tmdbApiKey: req.headers['x-fixture-key'] },
        })
      ).catch(next),
}));
import reviews from './reviews.js';

it.each([
  [
    'HTTP 429',
    () => new TMDBLookupHttpError(429, '20', 'Too many requests'),
    20,
  ],
  ['HTTP 503', () => new TMDBLookupHttpError(503, '27', 'Unavailable'), 27],
  ['shared cooldown', () => new RateLimitedError(42), 42],
] as const)(
  'preserves %s across IMDb and numeric TMDB requests for the same key',
  async (key, error, seconds) => {
    const app = express();
    app.use('/Venaryo/Reviews', reviews);
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const port = (server.address() as AddressInfo).port;
    const url = `http://127.0.0.1:${port}/Venaryo/Reviews?kind=movie&source=tmdb&page=1&id=`;
    mocks.find.mockReset();
    mocks.read.mockReset();
    mocks.find.mockRejectedValue(error());
    try {
      const first = await fetch(url + 'tt1234567', {
        headers: { 'x-fixture-key': key },
      });
      expect(first.status).toBe(503);
      expect(Number(first.headers.get('Retry-After'))).toBe(seconds);
      await first.text();
      const second = await fetch(url + '2', {
        headers: { 'x-fixture-key': key },
      });
      expect(second.status).toBe(503);
      expect(Number(second.headers.get('Retry-After'))).toBeGreaterThanOrEqual(
        seconds - 1
      );
      await second.text();
      expect(mocks.find).toHaveBeenCalledTimes(1);
      expect(mocks.read).not.toHaveBeenCalled();
      // A different credential remains eligible. The complete empty page is cached.
      mocks.find.mockResolvedValue(undefined);
      const other = await fetch(url + 'tt1234567', {
        headers: { 'x-fixture-key': key + '-other' },
      });
      expect(other.status).toBe(200);
      expect(await other.json()).toEqual({ items: [], more: false });
      expect(mocks.find).toHaveBeenCalledTimes(2);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }
);
