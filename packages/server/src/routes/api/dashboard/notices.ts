import { recordNotification } from '../../../utils/notification-history.js';
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import {
  cachedCinemetaTitles,
  isNoticeProviderId,
  config,
  createLogger,
  NoticeError,
  noticeInputSchema,
  NoticeRepository,
} from '@aiostreams/core';
import { requireAdmin } from '../../../middlewares/auth.js';
import { createResponse } from '../../../utils/responses.js';
import { noticePage } from '../../../utils/notice-params.js';
import { indexBudget, titleIndex } from '../../jellyfin/search-index.js';

const router: Router = Router();
const logger = createLogger('notices');
router.use(requireAdmin);
router.use((req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
    // Browser credential cookies must not authorize a cross-origin write.
    const site = req.get('sec-fetch-site');
    const origin = req.get('origin');
    let mismatch = false;
    if (origin) {
      try {
        mismatch =
          new URL(origin).host.toLowerCase() !== req.get('host')?.toLowerCase();
      } catch {
        mismatch = true;
      }
    }
    if (mismatch || site === 'cross-site' || site === 'same-site') {
      res.status(403).json(
        createResponse({
          success: false,
          error: {
            code: 'FORBIDDEN',
            message: 'Cross-origin change rejected',
          },
        })
      );
      return;
    }
  }
  next();
});
const success = (res: Response, data: unknown, status = 200) =>
  res.status(status).json(createResponse({ success: true, data }));
type Handler = (req: Request, res: Response) => Promise<void> | void;
const route =
  (handle: Handler): Handler =>
  async (req, res) => {
    try {
      await handle(req, res);
    } catch (e) {
      const status =
        e instanceof NoticeError
          ? e.status
          : e instanceof z.ZodError
            ? 400
            : 500;
      if (status === 500) logger.error('Admin notice operation failed');
      const message =
        e instanceof NoticeError
          ? e.message
          : e instanceof z.ZodError
            ? 'Invalid notice request'
            : 'Could not complete the notice operation';
      res.status(status).json(
        createResponse({
          success: false,
          error: {
            code:
              status === 404
                ? 'NOT_FOUND'
                : status === 409
                  ? 'CONFLICT'
                  : status >= 500
                    ? 'INTERNAL_ERROR'
                    : 'INVALID_NOTICE',
            message,
          },
        })
      );
    }
  };
const precondition = z.strictObject({
  expectedUpdatedAt: z.number().int().nonnegative(),
});
const idOf = (req: Request) => z.uuid().parse(req.params.id);
const actor = (req: Request) => req.user!.username;
const logChange = (id: string, action: string, operator: string) =>
  logger.info({ noticeId: id, action, operator }, 'Notice administration');
router.get(
  '/',
  route(async (req, res) => {
    success(res, await NoticeRepository.list(noticePage.parse(req.query)));
  })
);
router.get(
  '/targets',
  route(async (req, res) => {
    const { q } = z
      .strictObject({ q: z.string().trim().min(2).max(128) })
      .parse(req.query);
    // The global index never aggregates subscriber catalogs here.
    // Explicitly opted-in aliases have their own notice-only namespace.
    const warm = config.resources.warm;
    const items = indexBudget()
      ? warm.scope === 'global'
        ? await titleIndex.approvedNoticeTargets(q, warm.aliases)
        : titleIndex.noticeTargets(q, warm.aliases)
      : [];
    // A cached Cinemeta title also works when the private shelf index is cold.
    // Use the cache only. No private search text should leave this endpoint.
    const seen = new Set(
      items.map((t) => [t.kind, t.provider, t.id].join(':'))
    );
    for (const t of cachedCinemetaTitles(q, 25)) {
      if (items.length >= 25) break;
      const key = [t.type, 'imdb', t.id].join(':');
      if (seen.has(key) || !isNoticeProviderId('imdb', t.id)) continue;
      const label = t.name.trim().slice(0, 180);
      if (!label) continue;
      items.push({
        kind: t.type,
        provider: 'imdb',
        id: t.id,
        label,
        ...(t.year ? { year: t.year } : {}),
      });
      seen.add(key);
    }
    success(res, { items });
  })
);
router.post(
  '/',
  route(async (req, res) => {
    const v = noticeInputSchema.parse(req.body);
    const n = await NoticeRepository.create(v, actor(req));
    logChange(n.id, 'created', actor(req));
    success(res, { notice: n }, 201);
  })
);
router.put(
  '/:id',
  route(async (req, res) => {
    const id = idOf(req);
    const { expectedUpdatedAt, ...input } = z
      .object(precondition.shape)
      .passthrough()
      .parse(req.body);
    const v = noticeInputSchema.parse(input);
    const n = await NoticeRepository.edit(id, v, actor(req), expectedUpdatedAt);
    logChange(id, 'edited', actor(req));
    success(res, { notice: n });
  })
);
for (const [action, status] of [
  ['publish', 'published'],
  ['withdraw', 'withdrawn'],
] as const) {
  router.post(
    '/:id/' + action,
    route(async (req, res) => {
      const id = idOf(req);
      const { expectedUpdatedAt } = precondition.parse(req.body);
      const n = await NoticeRepository.status(
        id,
        status,
        actor(req),
        expectedUpdatedAt
      );
      // Concurrent or idempotent publication does not create a second event.
      if (n.updatedAt !== expectedUpdatedAt)
        recordNotification({
          kind: 'notice',
          channel: 'inbox',
          state: status,
          count: 1,
          availableAt: status === 'published' ? n.startsAt : null,
          expiresAt: n.expiresAt,
        });
      logChange(id, action, actor(req));
      success(res, { notice: n });
    })
  );
}
router.delete(
  '/:id',
  route(async (req, res) => {
    const id = idOf(req);
    const { expectedUpdatedAt } = precondition.parse(req.body);
    await NoticeRepository.remove(id, expectedUpdatedAt);
    logChange(id, 'deleted', actor(req));
    success(res, { deleted: true });
  })
);
export default router;
