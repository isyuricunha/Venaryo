import { Router } from 'express';
import {
  createLogger,
  constants,
  settingsStore,
  encryptString,
  decryptString,
  UserRepository,
  ConfigProfileRepository,
} from '@aiostreams/core';
import {
  getMailSettings,
  sendMail,
  renderTestEmail,
} from '../../../utils/mail.js';
import { z, ZodError } from 'zod';
import { formatZodError } from '@aiostreams/core';
import { requireAdmin } from '../../../middlewares/auth.js';
import { createResponse } from '../../../utils/responses.js';

const logger = createLogger('dashboard-mail');
const APIError = constants.APIError;

const router: Router = Router();
router.use(requireAdmin);

// GET /dashboard/mail — current mail settings without secrets.
router.get('/', async (_req, res) => {
  const settings = getMailSettings();
  res.status(200).json(
    createResponse({
      success: true,
      data: {
        enabled: settings.enabled,
        host: settings.host,
        port: settings.port,
        secure: settings.secure,
        username: settings.username,
        hasPassword: settings.password !== '',
        fromAddress: settings.fromAddress,
        inviteTtlHours: settings.inviteTtlHours,
        resetTtlHours: settings.resetTtlHours,
        inheritFromUuid: settings.inheritFromUuid,
      },
    })
  );
});

// PUT /dashboard/mail — update SMTP settings. An absent or empty password
// keeps the stored one (it is never echoed back).
router.put('/', async (req, res, next) => {
  const body = z
    .object({
      enabled: z.boolean().optional(),
      host: z.string().max(255).optional(),
      port: z.number().int().min(1).max(65535).optional(),
      secure: z.boolean().optional(),
      username: z.string().max(255).optional(),
      password: z.string().max(255).optional(),
      fromAddress: z.string().max(320).optional(),
      inviteTtlHours: z.number().int().min(1).max(168).optional(),
      resetTtlHours: z.number().int().min(1).max(12).optional(),
    })
    .safeParse(req.body ?? {});

  if (!body.success) {
    next(new APIError(constants.ErrorCode.BAD_REQUEST));
    return;
  }

  const username =
    (req as { user?: { username?: string } }).user?.username ?? 'admin';

  try {
    const changes: string[] = [];
    const store = async (key: string, value: unknown) => {
      await settingsStore.set(key, value, username);
      changes.push(key);
    };

    const input = body.data;
    const current = getMailSettings();
    const destinationChanged =
      (input.host?.trim() ?? current.host) !== current.host ||
      (input.port ?? current.port) !== current.port ||
      (input.secure ?? current.secure) !== current.secure ||
      (input.username?.trim() ?? current.username) !== current.username;
    if (
      current.password &&
      destinationChanged &&
      !input.password &&
      (input.username?.trim() ?? current.username)
    ) {
      throw new APIError(
        constants.ErrorCode.BAD_REQUEST,
        undefined,
        'Enter the password again when changing SMTP connection settings'
      );
    }
    // Do not reuse a saved secret for a different destination, even if a later write fails.
    if (current.password && destinationChanged)
      await store('mail.password', '');
    if (input.enabled === false) await store('mail.enabled', false);
    if (input.host !== undefined) await store('mail.host', input.host.trim());
    if (input.port !== undefined) await store('mail.port', input.port);
    if (input.secure !== undefined) await store('mail.secure', input.secure);
    if (input.username !== undefined)
      await store('mail.username', input.username.trim());
    if (input.password !== undefined && input.password !== '') {
      const { success, data } = encryptString(input.password);
      if (!success) throw new APIError(constants.ErrorCode.ENCRYPTION_ERROR);
      await store('mail.password', data);
    }
    if (input.fromAddress !== undefined)
      await store('mail.fromAddress', input.fromAddress.trim());
    if (input.inviteTtlHours !== undefined)
      await store('mail.inviteTtlHours', input.inviteTtlHours);
    if (input.resetTtlHours !== undefined)
      await store('mail.resetTtlHours', input.resetTtlHours);

    if (input.enabled === true) await store('mail.enabled', true);
    logger.info({ updated: changes, username }, 'mail settings updated');
    res.status(200).json(
      createResponse({
        success: true,
        detail: 'Mail settings saved',
        data: { updated: changes },
      })
    );
  } catch (error) {
    if (error instanceof APIError) {
      next(error);
      return;
    }
    if (error instanceof ZodError) {
      next(
        new APIError(
          constants.ErrorCode.BAD_REQUEST,
          undefined,
          formatZodError(error, { singleLine: true })
        )
      );
      return;
    }
    logger.error(error);
    next(new APIError(constants.ErrorCode.INTERNAL_SERVER_ERROR));
  }
});

// POST /dashboard/mail/test — deliver a test message through the saved relay.
router.post('/test', async (req, res, next) => {
  const to = z
    .string()
    .email()
    .safeParse((req.body ?? {}).to ?? '');

  try {
    await sendMail({
      to: to.success ? to.data : getMailSettings().fromAddress,
      ...renderTestEmail(),
    });
    res
      .status(200)
      .json(createResponse({ success: true, detail: 'Test email sent' }));
  } catch (error) {
    if (error instanceof APIError) {
      next(error);
      return;
    }
    logger.error(error);
    next(new APIError(constants.ErrorCode.INTERNAL_SERVER_ERROR));
  }
});

// PUT /dashboard/mail/inheritance — choose the source configuration that
// invited profiles inherit live. Validated against the admin's own saved
// config profiles: the stored password is decrypted with the instance key
// and the configuration is loaded once here so problems surface in the
// dashboard instead of at invite acceptance.
router.put('/inheritance', async (req, res, next) => {
  const body = z.object({ uuid: z.string().uuid() }).safeParse(req.body ?? {});

  if (!body.success) {
    next(new APIError(constants.ErrorCode.MISSING_REQUIRED_FIELDS));
    return;
  }

  const username =
    (req as { user?: { username?: string } }).user?.username ?? 'admin';

  try {
    const stored = await ConfigProfileRepository.secretForUuid(body.data.uuid);
    if (!stored) {
      next(
        new APIError(
          constants.ErrorCode.USER_INVALID_DETAILS,
          undefined,
          'That configuration is not saved on this account'
        )
      );
      return;
    }
    const { success, data: sourcePassword } = decryptString(
      stored.encryptedPassword
    );
    if (!success || !sourcePassword) {
      throw new APIError(constants.ErrorCode.ENCRYPTION_ERROR);
    }
    const source = await UserRepository.getRawUser(
      body.data.uuid,
      sourcePassword
    );
    if (!source) {
      next(new APIError(constants.ErrorCode.USER_INVALID_DETAILS));
      return;
    }

    await settingsStore.set('mail.inheritFromUuid', body.data.uuid, username);

    logger.info(
      { uuid: body.data.uuid, username },
      'inheritance source profile updated'
    );
    res.status(200).json(
      createResponse({
        success: true,
        detail: 'Source profile set',
        data: { inheritFromUuid: body.data.uuid },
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

// POST /dashboard/mail/send-invite

export default router;
