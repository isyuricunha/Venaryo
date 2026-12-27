import {
  episodeStatus,
  episodeHistory,
} from '../../jellyfin/episode-monitor.js';
import { Router } from 'express';
import { z } from 'zod';
import {
  config,
  settingsStore,
  encryptString,
  decryptString,
  ConfigProfileRepository,
  profilesOf,
  getDb,
  sql,
} from '@aiostreams/core';
import { resolveConfig } from '../../jellyfin/context.js';
import { createResponse } from '../../../utils/responses.js';
import {
  validWebhook,
  hash,
  webhookList,
} from '../../../utils/catalog-digest.js';
import { notificationStatus } from '../../../utils/catalog-alerts.js';

const router: Router = Router();
function savedHooks() {
  if (!config.jellyfin.catalogHook) return [];
  const saved = decryptString(config.jellyfin.catalogHook);
  if (!saved.success || !saved.data) return null;
  try {
    return webhookList(saved.data);
  } catch {
    return null;
  }
}
const hookId = (url: string) => hash(url).slice(0, 16);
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
router.get('/', async (req, res) => {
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
        destinations: savedHooks()?.map(hookId) ?? [],
        status: notificationStatus(),
        episodes: {
          ...episodeStatus(),
          ...(await episodeHistory(req.query.failures === '1')),
        },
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
  z.object({
    action: z.literal('episodes'),
    minutes: z.number().int().min(0).max(1440),
  }),
  z.object({ action: z.literal('maintenance'), value: z.boolean() }),
  z.object({
    action: z.literal('alerts'),
    value: z.boolean(),
    url: z.string().max(300).optional(),
    remove: z.boolean().optional(),
    append: z.boolean().optional(),
    removeId: z
      .string()
      .regex(/^[a-f0-9]{16}$/)
      .optional(),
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
    if (input.action === 'episodes') {
      await settingsStore.set(
        'jellyfin.episodeCheckMinutes',
        input.minutes,
        actor
      );
    } else if (input.action === 'block') {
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
      const saved = savedHooks();
      if (
        (input.url && !validWebhook(input.url)) ||
        (input.append && (!input.url || !saved)) ||
        (input.removeId &&
          (input.url ||
            input.remove ||
            !saved?.some((u) => hookId(u) === input.removeId))) ||
        (input.remove && (input.url || input.value))
      ) {
        res.sendStatus(400);
        return;
      }
      const urls = input.remove
        ? []
        : input.url
          ? input.append
            ? [...new Set([...(saved ?? []), input.url])]
            : [input.url]
          : (saved ?? []).filter((u) => hookId(u) !== input.removeId);
      const enabled = input.value && !(input.removeId && !urls.length);
      if (urls.length > 10 || (enabled && (!source || !urls.length))) {
        res.sendStatus(400);
        return;
      }
      if (!enabled)
        await settingsStore.set('jellyfin.notifyCatalogs', false, actor);
      if (input.remove || input.url || input.removeId) {
        let value = '';
        if (urls.length) {
          const encrypted = encryptString(urls.join('\n'));
          if (!encrypted.success) {
            res.sendStatus(500);
            return;
          }
          value = encrypted.data;
        }
        await settingsStore.set('jellyfin.catalogHook', value, actor);
      }
      if (enabled)
        await settingsStore.set('jellyfin.notifyCatalogs', true, actor);
    }
    res.sendStatus(204);
  } finally {
    updating = false;
  }
});
export default router;
