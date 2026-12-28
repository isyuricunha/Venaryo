import { Router } from 'express';
import {
  createLogger,
  constants,
  AuthTokensRepository,
  UserRepository,
  ConfigProfileRepository,
} from '@aiostreams/core';
import { z } from 'zod';
import { requireAdmin } from '../../../middlewares/auth.js';
import { createResponse } from '../../../utils/responses.js';
import {
  getMailSettings,
  assertMailReady,
  sendMail,
  renderInviteEmail,
  renderResetEmail,
  absoluteUrl,
} from '../../../utils/mail.js';

const logger = createLogger('dashboard-invites');
const APIError = constants.APIError;

const router: Router = Router();
router.use(requireAdmin);
router.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

const emailSchema = z
  .string()
  .email()
  .transform((v) => v.trim().toLowerCase());

function tokenStatus(row: {
  expiresAt: number;
  usedAt: number | null;
}): 'pending' | 'used' | 'expired' {
  if (row.usedAt !== null) return 'used';
  if (row.expiresAt <= Date.now()) return 'expired';
  return 'pending';
}

// GET /dashboard/invites — every invite ever created, newest first.
router.get('/', async (_req, res) => {
  const rows = await AuthTokensRepository.list('invite');
  res.status(200).json(
    createResponse({
      success: true,
      data: {
        invites: rows.map((row) => ({
          id: row.id,
          email: row.delivery === 'link' ? null : row.email,
          delivery: row.delivery,
          createdBy: row.created_by ?? '',
          createdAt: row.created_at,
          expiresAt: row.expires_at,
          usedAt: row.used_at,
          status: tokenStatus({
            expiresAt: row.expires_at,
            usedAt: row.used_at,
          }),
        })),
      },
    })
  );
});

// POST /dashboard/invites — email an invite, or return a link once for manual sharing.
router.post('/', async (req, res, next) => {
  const body = z
    .union([
      z.object({ delivery: z.literal('email').optional(), email: emailSchema }),
      z.strictObject({
        delivery: z.literal('link'),
        ttlHours: z.number().int().min(1).max(168).optional(),
      }),
    ])
    .safeParse(req.body ?? {});
  if (!body.success) {
    next(new APIError(constants.ErrorCode.MISSING_REQUIRED_FIELDS));
    return;
  }

  const createdBy =
    (req as { user?: { username?: string } }).user?.username ?? 'admin';

  try {
    const settings = getMailSettings();
    if (body.data.delivery === 'link') {
      // Do not trust the incoming Host header (or forwarded headers) when
      // generating an administrative capability URL.
      const source = settings.inheritFromUuid;
      if (!source || !(await ConfigProfileRepository.secretForUuid(source))) {
        next(
          new APIError(
            constants.ErrorCode.MISSING_REQUIRED_FIELDS,
            undefined,
            'Set the source profile before creating an invite'
          )
        );
        return;
      }
      const url = new URL(absoluteUrl('invite/link'));
      if (
        !['http:', 'https:'].includes(url.protocol) ||
        url.username ||
        url.password ||
        url.search ||
        url.hash
      ) {
        next(
          new APIError(
            constants.ErrorCode.BAD_REQUEST,
            undefined,
            'Set a valid instance base URL'
          )
        );
        return;
      }
      const created = await AuthTokensRepository.create('invite', {
        email: '',
        delivery: 'link',
        createdBy,
        ttlMs: (body.data.ttlHours ?? settings.inviteTtlHours) * 3_600_000,
      });
      // Fragments are never sent in HTTP requests or Referer headers; the
      // accept page submits the token only in the request body.
      url.hash = 'token=' + created.token;
      logger.info({ inviteId: created.id }, 'manual profile invite created');
      res
        .set('Cache-Control', 'no-store')
        .status(201)
        .json(
          createResponse({
            success: true,
            detail: 'Invite link created',
            data: {
              id: created.id,
              delivery: 'link',
              expiresAt: created.expiresAt,
              link: url.href,
            },
          })
        );
      return;
    }
    assertMailReady(settings);
    const created = await AuthTokensRepository.create('invite', {
      email: body.data.email,
      createdBy,
      ttlMs: settings.inviteTtlHours * 3_600_000,
    });
    const link = absoluteUrl(`invite/${created.token}`);
    const expiresAt = new Date(created.expiresAt);
    await sendMail({
      to: created.email,
      ...renderInviteEmail(link, expiresAt),
    });
    logger.info(
      { inviteId: created.id, email: created.email },
      'profile invite sent'
    );
    res.status(201).json(
      createResponse({
        success: true,
        detail: 'Invite sent',
        data: {
          id: created.id,
          email: created.email,
          expiresAt: created.expiresAt,
        },
      })
    );
  } catch (error) {
    if (error instanceof APIError) {
      next(error);
      return;
    }
    logger.error(error);
    next(new APIError(constants.ErrorCode.INTERNAL_SERVER_ERROR));
  }
});

// DELETE /dashboard/invites/:id — revoke a pending invite.
router.delete('/:id', async (req, res, next) => {
  const revoked = await AuthTokensRepository.revoke(
    req.params.id,
    'invite'
  ).catch(() => false);
  if (!revoked) {
    next(new APIError(constants.ErrorCode.BAD_REQUEST));
    return;
  }
  res
    .status(200)
    .json(createResponse({ success: true, detail: 'Invite revoked' }));
});

// POST /dashboard/users/:uuid/reset-link — email a password reset link to a
// profile that has an email address on file.
router.post('/users/:uuid/reset-link', async (req, res, next) => {
  const uuid = z.string().uuid().safeParse(req.params.uuid);
  if (!uuid.success) {
    next(new APIError(constants.ErrorCode.MISSING_REQUIRED_FIELDS));
    return;
  }

  try {
    const settings = getMailSettings();
    assertMailReady(settings);
    const email = await UserRepository.getEmail(uuid.data);
    if (!email) {
      next(
        new APIError(
          constants.ErrorCode.MISSING_REQUIRED_FIELDS,
          undefined,
          'This profile has no email address on file'
        )
      );
      return;
    }
    const created = await AuthTokensRepository.create('password-reset', {
      email,
      uuid: uuid.data,
      createdBy:
        (req as { user?: { username?: string } }).user?.username ?? 'admin',
      ttlMs: settings.resetTtlHours * 3_600_000,
    });
    const link = absoluteUrl(`reset/${created.token}`);
    const expiresAt = new Date(created.expiresAt);
    await sendMail({ to: email, ...renderResetEmail(link, expiresAt) });
    logger.info(
      { resetId: created.id, uuid: uuid.data },
      'password reset link sent'
    );
    res.status(201).json(
      createResponse({
        success: true,
        detail: 'Password reset link sent',
        data: { id: created.id, email, expiresAt: created.expiresAt },
      })
    );
  } catch (error) {
    if (error instanceof APIError) {
      next(error);
      return;
    }
    logger.error(error);
    next(new APIError(constants.ErrorCode.INTERNAL_SERVER_ERROR));
  }
});

export default router;
