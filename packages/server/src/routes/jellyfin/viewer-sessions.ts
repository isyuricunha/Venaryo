import { Router, type Response } from 'express';
import {
  DirectMediaSessionRepository,
  isOwner,
  readToken,
} from '@aiostreams/core';
import { z } from 'zod';
import { jf, type JellyfinRequestContext } from './context.js';

const router: Router = Router();
const pageSize = 50;
const sessionId = z.string().regex(/^[a-f0-9]{64}$/);
const pageSchema = z.coerce.number().int().min(0).max(100000);

function current(ctx: JellyfinRequestContext, res: Response) {
  res.set('Cache-Control', 'private, no-store');
  if (ctx.apiKey) {
    res.status(403).json({ Message: 'Use a signed-in viewer session' });
    return undefined;
  }
  const claim = readToken(ctx.token);
  return claim?.u === ctx.uuid && sessionId.safeParse(claim.s).success
    ? claim.s
    : undefined;
}
const profileScope = (ctx: JellyfinRequestContext) =>
  isOwner(ctx.profile) ? null : ctx.profile.id;

router.get(
  '/',
  jf(async (req, res, ctx) => {
    const id = current(ctx, res);
    if (res.headersSent) return;
    if (!id) {
      // Older clients may retain tokens issued before session tracking existed.
      res.json({ managed: false, sessions: [], total: 0, pageSize });
      return;
    }
    const page = pageSchema.safeParse(req.query.page ?? 0);
    if (!page.success) {
      res.status(400).json({ Message: 'Invalid page' });
      return;
    }
    const result = await DirectMediaSessionRepository.listForViewer(
      ctx.uuid,
      profileScope(ctx),
      id,
      page.data * pageSize,
      pageSize
    );
    res.json({ managed: true, ...result, pageSize });
  })
);

router.post(
  '/Revoke',
  jf(async (req, res, ctx) => {
    const id = current(ctx, res);
    if (res.headersSent) return;
    if (!id) {
      res.status(409).json({ Message: 'Sign in again to manage devices' });
      return;
    }
    const requested = sessionId.safeParse(req.body?.id);
    if (
      !req.is('application/json') ||
      !requested.success ||
      requested.data === id
    ) {
      res.status(400).json({ Message: 'Choose another device' });
      return;
    }
    const removed = await DirectMediaSessionRepository.revokeForViewer(
      ctx.uuid,
      profileScope(ctx),
      id,
      requested.data
    );
    if (!removed) {
      res.status(404).json({ Message: 'Device not found' });
      return;
    }
    res.json({ revoked: 1 });
  })
);

router.post(
  '/RevokeOthers',
  jf(async (req, res, ctx) => {
    const id = current(ctx, res);
    if (res.headersSent) return;
    if (!id) {
      res.status(409).json({ Message: 'Sign in again to manage devices' });
      return;
    }
    if (!req.is('application/json')) {
      res.status(400).json({ Message: 'Invalid request' });
      return;
    }
    const revoked = await DirectMediaSessionRepository.revokeOthers(
      ctx.uuid,
      profileScope(ctx),
      id
    );
    res.json({ revoked });
  })
);

export default router;
