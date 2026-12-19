import {
  hash,
  type Entry,
  sendDigest,
  validWebhook,
  updates,
} from './catalog-digest.js';
import { readFile, writeFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import {
  AIOStreams,
  config,
  ConfigProfileRepository,
  decryptString,
  exposedCatalogs,
  getCatalogPage,
  getDataFolder,
  UserRepository,
  limitedCatalog,
  assertConfigAccessKey,
  type MetaPreview,
} from '@aiostreams/core';

let status = 'Waiting for first check.';
export const notificationStatus = () => status;
let busy = false;
let cursor = 0;
let shelfCursor = 0;
export async function checkCatalogs() {
  const uuid = config.mail.inheritFromUuid;
  const hook = config.jellyfin.catalogHook;
  const active = () =>
    config.jellyfin.notifyCatalogs &&
    !config.jellyfin.maintenance &&
    hook === config.jellyfin.catalogHook &&
    uuid === config.mail.inheritFromUuid;
  if (!uuid || !active() || busy) return;
  busy = true;
  try {
    const url = decryptString(hook);
    if (!url.success || !url.data || !validWebhook(url.data)) throw Error();
    const stored = await ConfigProfileRepository.secretForUuid(uuid);
    if (!stored) throw Error();
    const pw = decryptString(stored.encryptedPassword);
    if (!pw.success || !pw.data) throw Error();
    const data = await UserRepository.getUser(uuid, pw.data, false);
    if (!data) throw Error();
    assertConfigAccessKey(data);
    const engine = await new AIOStreams(
      {
        ...data,
        uuid,
        encryptedPassword: stored.encryptedPassword,
        ip: undefined,
      },
      { path: 'jellyfin', skipFailedAddons: true }
    ).initialise();
    const all = exposedCatalogs(engine).filter(
      (c) =>
        ['anime', 'series', 'movie'].includes(c.type) &&
        /novos?|novas?|recent|lançamento|latest|new\b|atualiza|estreia|release/i.test(
          c.name || ''
        )
    );
    const groups = new Map<string, Entry[]>();
    const shows = new Map<string, MetaPreview>();
    const signal = AbortSignal.timeout(90000);
    const clean = (name: string) =>
      name
        .replace(/(?:https?:\/\/|www\.)\S+/gi, '')
        .replace(/[^\p{L}\p{N} .,:!?()'-]/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 100);
    const shelves =
      all.length <= 12
        ? all
        : [...all.slice(shelfCursor), ...all.slice(0, shelfCursor)].slice(
            0,
            12
          );
    shelfCursor = all.length > 12 ? (shelfCursor + 12) % all.length : 0;
    for (const c of shelves) {
      if (!active() || signal.aborted) return;
      const page = await limitedCatalog(
        uuid,
        () =>
          getCatalogPage(engine, c, {
            startIndex: 0,
            limit: 30,
            singlePage: true,
            signal,
          }),
        true,
        signal
      ).catch(() => null);
      if (!page?.items.length) continue;
      const movies: Entry[] = [];
      for (const item of page.items) {
        if (
          !item.name ||
          !clean(item.name) ||
          item.id.startsWith('aiostreamserror')
        )
          continue;
        if (item.type === 'movie')
          movies.push({
            id: hash('movie:' + item.id),
            line: '🎬 ' + clean(item.name),
          });
        else if (['series', 'anime'].includes(item.type))
          shows.set(item.type + ':' + item.id, item);
      }
      if (movies.length) groups.set(hash('shelf:' + c.id), movies);
    }
    const queue = [...shows.values()];
    for (let i = 0; i < Math.min(12, queue.length); i++) {
      if (!active() || signal.aborted) return;
      const show = queue[(cursor + i) % queue.length];
      const meta = await limitedCatalog(
        uuid,
        () => engine.getMeta(show.type, show.id),
        true,
        signal
      ).catch(() => null);
      const videos = meta?.data?.videos;
      if (!videos?.length) continue;
      const entries: Entry[] = [];
      for (const v of videos) {
        if (
          v.available === false ||
          (!v.released && v.available !== true) ||
          !v.episode ||
          !Number.isInteger(v.episode) ||
          !Number.isInteger(v.season ?? 1)
        )
          continue;
        if (v.released && !(Date.parse(v.released) <= Date.now())) continue;
        const ep = 'S' + (v.season ?? 1) + 'E' + v.episode;
        entries.push({
          id: hash(show.id + ':' + ep),
          line: '📺 ' + clean(show.name!) + ' · ' + ep,
        });
      }
      groups.set(hash('show:' + show.id), entries.slice(-100));
    }
    cursor = queue.length ? (cursor + 12) % queue.length : 0;
    if (!groups.size) {
      status = 'No matching release shelves or episode data.';
      return;
    }
    const file = join(getDataFolder(), 'venaryo-catalog-alerts.json');
    const scope = hash(uuid + ':' + hook);
    const raw = await readFile(file, 'utf8').catch((e) => {
      if (e.code === 'ENOENT') return '';
      throw e;
    });
    const old = raw ? JSON.parse(raw) : null;
    const { state, lines } = updates(
      old?.scope === scope ? old : { scope, seen: [], initialized: [] },
      groups
    );
    if (!active()) return;
    await sendDigest(url.data, lines);
    await writeFile(file + '.tmp', JSON.stringify(state), { mode: 0o600 });
    await rename(file + '.tmp', file);
    status =
      'Last check ' +
      new Date().toISOString() +
      ' · ' +
      groups.size +
      ' groups · ' +
      lines.length +
      ' updates.';
  } catch {
    status = 'Check failed. Retrying at the next interval.';
  } finally {
    busy = false;
  }
}
export function startCatalogAlerts() {
  setTimeout(() => void checkCatalogs(), 60000).unref();
  setInterval(() => void checkCatalogs(), 900000).unref();
}
