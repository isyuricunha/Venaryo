import { Router } from 'express';
import { z } from 'zod';
import {
  config,
  settingsStore,
  encryptString,
  ConfigProfileRepository,
  profilesOf,
  getDb,
  sql,
} from '@aiostreams/core';
import { resolveConfig } from '../../jellyfin/context.js';
import { createResponse } from '../../../utils/responses.js';
import { validWebhook } from '../../../utils/catalog-digest.js';
import { notificationStatus } from '../../../utils/catalog-alerts.js';

const router: Router = Router();
async function sourceProfiles() {
  const uuid = config.mail.inheritFromUuid;
  if (!uuid) return [];
  const stored = await ConfigProfileRepository.secretForUuid(uuid);
  if (!stored) return [];
  const data = await resolveConfig(uuid, stored.encryptedPassword);
  return data
    ? profilesOf(data)
        .filter((p) => p.id)
        .map((p) => ({ id: p.id, name: p.name || p.id }))
    : [];
}
router.get('/', async (_req, res) => {
  const j = config.jellyfin;
  res.set('Cache-Control', 'no-store').json(
    createResponse({
      success: true,
      data: {
        source: config.mail.inheritFromUuid,
        profiles: await sourceProfiles(),
        blocked: j.deniedViewers,
        maintenance: j.maintenance,
        enabled: j.notifyCatalogs,
        configured: !!j.catalogHook,
        status: notificationStatus(),
        limit: j.maxProfiles,
      },
    })
  );
});
const change = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('block'),
    uuid: z.string().uuid(),
    profile: z.string().max(128).optional(),
    value: z.boolean(),
  }),
  z.object({ action: z.literal('maintenance'), value: z.boolean() }),
  z.object({
    action: z.literal('alerts'),
    value: z.boolean(),
    url: z.string().max(300).optional(),
    remove: z.boolean().optional(),
  }),
]);
let updating = false;
router.put('/', async (req, res) => {
  const parsed = change.safeParse(req.body);
  if (!parsed.success || !req.is('application/json')) {
    res.sendStatus(400);
    return;
  }
  if (updating) {
    res.sendStatus(409);
    return;
  }
  updating = true;
  try {
    const input = parsed.data;
    const actor = req.user?.username ?? 'admin';
    const source = config.mail.inheritFromUuid;
    if (input.action === 'block') {
      const uuid = input.uuid.toLowerCase();
      if (input.profile) {
        if (
          uuid !== source ||
          !(await sourceProfiles()).some((p) => p.id === input.profile)
        ) {
          res.sendStatus(400);
          return;
        }
      } else if (
        uuid === source ||
        !(await getDb().maybeOne(
          sql`SELECT uuid FROM users WHERE uuid=${uuid}`
        ))
      ) {
        res.sendStatus(400);
        return;
      }
      const key = input.profile ? uuid + ':' + input.profile : uuid;
      const keys = new Set(config.jellyfin.deniedViewers);
      if (input.value) keys.add(key);
      else keys.delete(key);
      await settingsStore.set('jellyfin.deniedViewers', [...keys], actor);
    } else if (input.action === 'maintenance') {
      if (input.value && !source) {
        res.sendStatus(409);
        return;
      }
      await settingsStore.set('jellyfin.maintenance', input.value, actor);
    } else {
      if (
        (input.url && !validWebhook(input.url)) ||
        (input.value &&
          (!source ||
            input.remove ||
            (!input.url && !config.jellyfin.catalogHook)))
      ) {
        res.sendStatus(400);
        return;
      }
      if (!input.value)
        await settingsStore.set('jellyfin.notifyCatalogs', false, actor);
      if (input.remove)
        await settingsStore.set('jellyfin.catalogHook', '', actor);
      else if (input.url) {
        const encrypted = encryptString(input.url);
        if (!encrypted.success) {
          res.sendStatus(500);
          return;
        }
        await settingsStore.set('jellyfin.catalogHook', encrypted.data, actor);
      }
      if (input.value)
        await settingsStore.set('jellyfin.notifyCatalogs', true, actor);
    }
    res.sendStatus(204);
  } finally {
    updating = false;
  }
});
export default router;
