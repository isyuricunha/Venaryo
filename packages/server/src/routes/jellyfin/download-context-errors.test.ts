import express from 'express';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { expect, it, vi } from 'vitest';

const fixture = vi.hoisted(() => ({ log: vi.fn(), auth: vi.fn() }));
vi.mock('@aiostreams/core', () => ({
  Cache: { getInstance: () => ({}) },
  createLogger: () => ({ error: fixture.log }),
  extractAuth: fixture.auth,
}));
vi.mock('../../discord-membership.js', () => ({ discordRestriction: vi.fn() }));
vi.mock('../../viewer-access.js', () => ({
  ViewerDenied: class ViewerDenied extends Error {
    constructor(readonly reason: string) {
      super('Access denied');
    }
  },
  viewerDenial: vi.fn(),
  notice: {},
}));
vi.mock('../../utils/syncUserData.js', () => ({}));
vi.mock('../../utils/variant-context.js', () => ({}));
vi.mock('../../middlewares/ratelimit.js', () => ({
  attemptLimiter: () => ({}),
}));

import { ViewerDenied } from '../../viewer-access.js';
import {
  jellyfinContext,
  JellyfinConfigBusyError,
  jfOptional,
} from './context.js';

it('preserves typed denial/busy and redacts first-party native errors', async () => {
  const app = express();
  const failure = (mode: string) => {
    if (mode === 'deny') throw new ViewerDenied('blocked');
    if (mode === 'busy') throw new JellyfinConfigBusyError();
    throw new Error('https://fixture.invalid/private?token=secret-fixture');
  };
  app.use('/context', jellyfinContext);
  app.use(jfOptional((req) => failure(String(req.query.mode))));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const root = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  const request = (path: string, mode: string) =>
    fetch(
      root +
        path +
        '?ApiKey=secret-fixture&VenaryoDownloadKey=fixture-private&mode=' +
        mode
    );
  try {
    fixture.log.mockClear();
    for (const path of [
      '/Items/fixture/Download',
      '/Items/fixture/ChooseFile',
    ]) {
      const denial = await request(path, 'deny');
      expect(denial.status).toBe(403);
      expect(await denial.json()).toMatchObject({ Reason: 'blocked' });
      const busy = await request(path, 'busy');
      expect(busy.status).toBe(503);
      expect(busy.headers.get('Retry-After')).toBe('1');
      const unknown = await request(path, 'error');
      expect(unknown.status).toBe(500);
      expect(await unknown.json()).toEqual({
        Message: 'Download request failed',
      });
    }
    fixture.auth.mockImplementationOnce(() => failure('error'));
    const contextError = await request(
      '/context/Items/fixture/Download',
      'error'
    );
    expect(contextError.status).toBe(500);
    expect(await contextError.json()).toEqual({
      Message: 'Download request failed',
    });
    const scopeOnly = [
      'VenaryoDownloadScope=fixture-private',
      'vEnArYoDoWnLoAdScOpE=',
      'VenaryoDownloadScope%5Bnested%5D=fixture-private',
    ];
    for (const selection of scopeOnly) {
      fixture.auth.mockImplementationOnce(() => failure('error'));
      const response = await fetch(
        root +
          '/context/Items/fixture/CHOOSEFILE?ApiKey=secret-fixture&' +
          selection
      );
      expect(response.status).toBe(500);
      expect(await response.json()).toEqual({
        Message: 'Download request failed',
      });
    }
    for (const path of [
      '/context/Items/fixture/VenaryoDownload/Prepare',
      '/context/Venaryo/Downloads/fixture/File',
    ]) {
      fixture.auth.mockImplementationOnce(() => failure('error'));
      const response = await request(path, 'error');
      expect(response.status).toBe(500);
      expect(await response.json()).toEqual({
        Message: 'Download request failed',
      });
    }
    expect(fixture.log.mock.calls).toEqual([
      [{ operation: 'resolve' }, 'native download request failed'],
      [{ operation: 'choose-file' }, 'native download request failed'],
      [{ operation: 'resolve' }, 'native download request failed'],
      [{ operation: 'choose-file' }, 'native download request failed'],
      [{ operation: 'choose-file' }, 'native download request failed'],
      [{ operation: 'choose-file' }, 'native download request failed'],
      [{ operation: 'prepare' }, 'native download request failed'],
      [{ operation: 'artifact' }, 'native download request failed'],
    ]);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
