import { Router } from 'express';
import {
  createLogger,
  constants,
  settingsStore,
  encryptString,
  config as appConfig,
} from '@aiostreams/core';
import { z } from 'zod';
import { requireAdmin } from '../../../middlewares/auth.js';
import { createResponse } from '../../../utils/responses.js';

const logger = createLogger('dashboard-discord');
const APIError = constants.APIError;

const router: Router = Router();
router.use(requireAdmin);

const readDiscordSettings = () => ({
  enabled: appConfig.discord.enabled,
  clientId: appConfig.discord.clientId,
  clientSecret: appConfig.discord.clientSecret,
  guildId: appConfig.discord.guildId,
  allowedRoleIds: appConfig.discord.allowedRoleIds,
  maxAccounts: appConfig.discord.maxAccounts,
});

// GET /dashboard/discord — current Discord OAuth settings without secrets.
router.get('/', (_req, res) => {
  const settings = readDiscordSettings();
  res.status(200).json(
    createResponse({
      success: true,
      data: {
        enabled: settings.enabled,
        clientId: settings.clientId,
        hasSecret: settings.clientSecret !== '',
        guildId: settings.guildId,
        allowedRoleIds: settings.allowedRoleIds,
        maxAccounts: settings.maxAccounts,
      },
    })
  );
});

// PUT /dashboard/discord — update Discord OAuth settings. An absent or empty
// client secret keeps the stored one (it is never echoed back).
router.put('/', async (req, res, next) => {
  const body = z
    .object({
      enabled: z.boolean().optional(),
      clientId: z.string().max(64).optional(),
      clientSecret: z.string().trim().max(128).optional(),
      guildId: z.string().max(32).optional(),
      allowedRoleIds: z.string().max(512).optional(),
      maxAccounts: z.number().int().min(0).max(10000).optional(),
    })
    .safeParse(req.body ?? {});

  if (!body.success) {
    next(new APIError(constants.ErrorCode.BAD_REQUEST));
    return;
  }

  const input = body.data;
  const current = readDiscordSettings();
  const clientId = (input.clientId ?? current.clientId).trim();
  const guildId = (input.guildId ?? current.guildId).trim();
  const roles = (input.allowedRoleIds ?? current.allowedRoleIds).trim();
  const validId = (value: string) => /^\d{17,20}$/.test(value);
  const changedClient = current.clientId !== clientId && !!current.clientSecret;
  if (
    (changedClient && !input.clientSecret?.trim()) ||
    (roles && !roles.split(',').every((id) => validId(id.trim()))) ||
    ((input.enabled ?? current.enabled) &&
      (!validId(clientId) ||
        !validId(guildId) ||
        !(input.clientSecret?.trim() || current.clientSecret)))
  ) {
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

    if (input.enabled === false) await store('discord.enabled', false);
    if (input.clientId !== undefined)
      await store('discord.clientId', input.clientId.trim());
    if (input.clientSecret !== undefined && input.clientSecret !== '') {
      const { success, data } = encryptString(input.clientSecret);
      if (!success) throw new APIError(constants.ErrorCode.ENCRYPTION_ERROR);
      await store('discord.clientSecret', data);
    }
    if (input.guildId !== undefined)
      await store('discord.guildId', input.guildId.trim());
    if (input.allowedRoleIds !== undefined)
      await store(
        'discord.allowedRoleIds',
        input.allowedRoleIds.replace(/\s/g, '')
      );
    if (input.maxAccounts !== undefined)
      await store('discord.maxAccounts', input.maxAccounts);

    if (input.enabled === true) await store('discord.enabled', true);
    logger.info({ updated: changes, username }, 'Discord settings updated');
    res
      .status(200)
      .json(createResponse({ success: true, data: { updated: changes } }));
  } catch (error) {
    logger.error(
      { err: error instanceof Error ? error.message : String(error) },
      'failed to update Discord settings'
    );
    next(error);
  }
});

export default router;
