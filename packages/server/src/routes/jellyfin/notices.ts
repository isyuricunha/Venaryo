import {
  episodeAlerts,
  interests,
  suggestions,
  updateInterest,
} from './discovery.js';
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import {
  encryptString,
  getDb,
  sql,
  createLogger,
  NoticeError,
  NoticeRepository,
} from '@aiostreams/core';
import { jf } from './context.js';
import { noticePage, noticeTitleQuery } from '../../utils/notice-params.js';

const router: Router = Router({ mergeParams: true });
const logger = createLogger('viewer-notices');
type Owner = { uuid: string; profile: string };
const handler = (
  fn: (req: Request, res: Response, owner: Owner) => Promise<void>
) =>
  jf(async (req, res, ctx) => {
    // Service/API keys can impersonate profiles on other Jellyfin routes.
    // Receipts here describe a person, so accept only that person's token.
    res.set('Cache-Control', 'private, no-store');
    if (ctx.apiKey || !ctx.token) {
      res.status(403).json({ Message: 'A viewer session is required' });
      return;
    }
    try {
      await fn(req, res, { uuid: ctx.uuid, profile: ctx.profile.id });
    } catch (e) {
      if (e instanceof NoticeError) {
        res.status(e.status).json({ Message: e.message });
        return;
      }
      if (e instanceof z.ZodError) {
        res.status(400).json({ Message: 'Invalid notice request' });
        return;
      }
      logger.error('Viewer notice operation failed');
      res.status(500).json({ Message: 'Notices are unavailable' });
    }
  });
// A background worker must never persist the player's full access token.
// This envelope is not a Jellyfin token and only this read-only route accepts it.
router.post(
  '/Device',
  handler(async (req, res) => {
    const grant = encryptString(
      JSON.stringify({ deviceNotices: req.jf!.token })
    );
    if (!grant.success || !grant.data)
      throw new Error('Cannot issue notice grant');
    res.json({ grant: grant.data });
  })
);

router.get(
  '/Device',
  handler(async (_req, res, owner) => {
    const ctx = _req.jf!;
    const global = await NoticeRepository.device(owner);
    const alerts = await episodeAlerts(ctx);
    res.json({
      items: [
        ...global.items,
        ...alerts.map(({ id, title, body, revision, expiresAt }) => ({
          id,
          title,
          body,
          revision,
          expiresAt,
        })),
      ].slice(0, 50),
    });
  })
);

router.get(
  '/',
  handler(async (req, res, owner) => {
    const global = await NoticeRepository.inbox(
      owner,
      noticePage.parse(req.query)
    );
    res.json({ ...global, episodes: await episodeAlerts(req.jf!) });
  })
);
router.get(
  '/Title',
  handler(async (req, res, owner) => {
    const { target, page } = noticeTitleQuery.parse(req.query);
    res.json(await NoticeRepository.title(owner, target, page));
  })
);
router.post(
  '/read-all',
  handler(async (req, res, owner) => {
    z.strictObject({}).parse(req.body ?? {});
    await NoticeRepository.markAll(owner);
    await getDb().exec(
      sql`UPDATE episode_alerts SET seen=1 WHERE uuid=${owner.uuid} AND profile=${owner.profile} AND seen=0`
    );
    res.json({ ok: true });
  })
);
router.post(
  '/:id/read',
  handler(async (req, res, owner) => {
    const id = z.uuid().parse(req.params.id);
    const { revision } = z
      .strictObject({ revision: z.number().int().positive() })
      .parse(req.body);
    await NoticeRepository.mark(owner, id, revision);
    res.json({ ok: true });
  })
);
router.get(
  '/Discovery',
  handler(async (req, res) => {
    res.json(await interests(req.jf!));
  })
);
router.get(
  '/Suggestions',
  handler(async (req, res) => {
    res.json(await suggestions(req.jf!));
  })
);
router.post(
  '/Discovery',
  handler(async (req, res) => {
    if (!(await updateInterest(req.jf!, req.body))) {
      res.status(400).json({ Message: 'Invalid title' });
      return;
    }
    res.json({ ok: true });
  })
);
export default router;
