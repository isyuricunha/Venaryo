import { notificationHistoryObserverStatus } from '../../../utils/notification-history.js';
import { Router } from 'express';
import { z } from 'zod';
import {
  NotificationHistoryRepository,
  notificationHistoryKinds,
  notificationHistoryChannels,
  notificationHistoryStates,
} from '@aiostreams/core';
import { requireAdmin } from '../../../middlewares/auth.js';
import { createResponse } from '../../../utils/responses.js';

const router: Router = Router();
router.use(requireAdmin);
const page = z
  .strictObject({
    days: z
      .enum(['1', '7', '30'])
      .default('7')
      .transform((v) => Number(v) as 1 | 7 | 30),
    limit: z.coerce.number().int().min(1).max(100).default(25),
    kind: z.enum(notificationHistoryKinds).optional(),
    channel: z.enum(notificationHistoryChannels).optional(),
    state: z.enum(notificationHistoryStates).optional(),
    beforeAt: z.coerce
      .number()
      .int()
      .nonnegative()
      .max(Number.MAX_SAFE_INTEGER)
      .optional(),
    beforeId: z.uuid().optional(),
  })
  .refine((v) => (v.beforeAt === undefined) === (v.beforeId === undefined));
router.get('/', async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  const input = page.safeParse(req.query);
  if (!input.success) {
    res.status(400).json(
      createResponse({
        success: false,
        error: {
          code: 'INVALID_FILTER',
          message: 'Invalid notification history filter',
        },
      })
    );
    return;
  }
  try {
    res.json(
      createResponse({
        success: true,
        data: {
          ...(await NotificationHistoryRepository.list(input.data)),
          observer: notificationHistoryObserverStatus(),
        },
      })
    );
  } catch {
    res.status(500).json(
      createResponse({
        success: false,
        error: {
          code: 'INTERNAL_ERROR',
          message: 'Notification history is unavailable',
        },
      })
    );
  }
});
export default router;
