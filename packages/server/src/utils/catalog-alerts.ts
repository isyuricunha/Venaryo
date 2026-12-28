import { sendObservedDigest } from './notification-history.js';
import {
  hash,
  type Entry,
  type Snapshot,
  webhookList,
  selectReleases,
  updates,
} from './catalog-digest.js';
import { readFile, writeFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import {
  AIOStreams,
  releaseTime,
  releaseIso,
  config,
  ConfigProfileRepository,
  decryptString,
  encodeItemId,
  flushPendingIds,
  type ContentDescriptor,
  exposedCatalogs,
  getCatalogPage,
  getDataFolder,
  UserRepository,
  limitedCatalog,
  assertConfigAccessKey,
  type MetaPreview,
} from '@aiostreams/core';

// Materialize links once before sending to any channel so the mapping is
// available to a viewer opening an embed immediately.
async function prepareCards(entries: Entry[]) {
  for (const entry of entries) {
    const card = entry.card?.();
    if (card) entry.card = () => card;
  }
  await flushPendingIds();
}
let status = 'Waiting for first check.';
export const notificationStatus = () => status;
let busy = false;

let shelfCursor = 0;
function playerLink(d: ContentDescriptor) {
  try {
    const origin = new URL(config.bootstrap.baseUrl!);
    if (origin.protocol !== 'https:' || origin.username || origin.password)
      return;
    return origin.origin + '/jellyfin/web/#/item/' + encodeItemId(d);
  } catch {
    return;
  }
}
export function recentReleases(groups: Map<string, Entry[]>, now: number) {
  const found = new Map<string, Entry>();
  for (const entries of groups.values())
    for (const e of entries) {
      if (
        e.released !== undefined &&
        e.released > now - 86400000 &&
        e.released <= now
      )
        found.set(e.id, e);
    }
  return selectReleases([...found.values()], now);
}
export async function checkCatalogs(recap = false) {
  const uuid = config.mail.inheritFromUuid;
  const hook = config.jellyfin.catalogHook;
  const active = () =>
    config.jellyfin.notifyCatalogs &&
    !config.jellyfin.maintenance &&
    hook === config.jellyfin.catalogHook &&
    uuid === config.mail.inheritFromUuid;
  if (!uuid || !active() || busy) return;
  busy = true;
  let stage = 'configuration';
  const stamp = () => new Date().toISOString();
  try {
    const url = decryptString(hook);
    if (!url.success || !url.data) throw Error();
    const urls = webhookList(url.data);
    const stored = await ConfigProfileRepository.secretForUuid(uuid);
    if (!stored) throw Error();
    const pw = decryptString(stored.encryptedPassword);
    if (!pw.success || !pw.data) throw Error();
    const data = await UserRepository.getUser(uuid, pw.data, false);
    if (!data) throw Error();
    assertConfigAccessKey(data);
    const file = join(getDataFolder(), 'venaryo-catalog-alerts.json');
    const scope = hash('destinations:' + uuid);
    stage = 'snapshot';
    const raw = await readFile(file, 'utf8').catch((e) => {
      if (e.code === 'ENOENT') return '';
      throw e;
    });
    const prior: Snapshot | null = raw ? JSON.parse(raw) : null;
    const old: Snapshot =
      prior &&
      (prior.scope === scope || prior.scope === hash(uuid + ':' + hook))
        ? { ...prior, scope }
        : { scope, seen: [], initialized: [] };
    const save = async (snapshot: Snapshot) => {
      await writeFile(file + '.tmp', JSON.stringify(snapshot), { mode: 0o600 });
      await rename(file + '.tmp', file);
    };
    const started = old.started ?? Date.now();
    const checked = { ...old.checked };
    const seen = new Set(old.seen);
    const initialized = new Set(old.initialized);
    const priority = new Set<string>();
    let failures = 0,
      scanned = 0,
      episodes = 0;
    stage = 'catalog discovery';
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
        ['anime', 'series', 'movie', 'mixed'].includes(c.type) &&
        /novos?|novas?|recent|lan[cç]amento|latest|new\b|atualiza|estreia|release|epis[oó]dio|episode|adicionado|airing|updated/i.test(
          c.name || ''
        )
    );
    const groups = new Map<string, Entry[]>();
    const animeIds = new Set<string>();
    const shows = new Map<string, MetaPreview>();
    const episodeTitles = new Set<string>();
    const signal = AbortSignal.timeout(recap ? 300000 : 90000);
    const clean = (name: string) =>
      name
        .replace(/(?:https?:\/\/|www\.)\S+/gi, '')
        .replace(/[^\p{L}\p{N} .,:!?()'-]/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 100);
    const shelves =
      recap || all.length <= 12
        ? all
        : [...all.slice(shelfCursor), ...all.slice(0, shelfCursor)].slice(
            0,
            12
          );
    if (!recap)
      shelfCursor = all.length > 12 ? (shelfCursor + 12) % all.length : 0;
    stage = 'catalog pages';
    for (const c of shelves) {
      if (!active()) return;
      if (signal.aborted) break;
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
      if (!page?.items.length) {
        failures++;
        continue;
      }
      scanned++;
      const titles: Entry[] = [];
      const titleGroup = hash('titles:' + c.type + ':' + c.id);
      const anime = /anime/i.test(c.name || '') || c.type === 'anime';
      const episodeFeed = /epis[oó]dio|episode/i.test(c.name || '');
      const movies: Entry[] = [];
      for (const item of page.items) {
        if (
          !item.name ||
          !clean(item.name) ||
          item.id.startsWith('aiostreamserror')
        )
          continue;
        const released =
          typeof item.released === 'string'
            ? releaseTime(releaseIso(item.released, item.id))
            : undefined;
        const titleCard = () => ({
          category:
            item.type === 'movie'
              ? ('Filmes' as const)
              : animeIds.has(item.id)
                ? ('Animes' as const)
                : ('Séries' as const),
          // Keep legacy identity cleaning separate from display normalization.
          title: item.name!,
          released,
          poster: item.poster,
          backdrop: item.background,
          link: playerLink({
            k: item.type === 'movie' ? 'movie' : 'series',
            t: item.type,
            i: item.id,
          }),
        });
        if (item.type === 'movie')
          movies.push({
            id: hash('movie:' + item.id),
            line: '🎬 ' + clean(item.name),
            released,
            card: titleCard,
          });
        else if (['series', 'anime'].includes(item.type)) {
          // A sorted episode window differs from the legacy last-100 array.
          // Baseline it separately to avoid announcing old specials on upgrade.
          const key = hash('episodes-v2:' + item.id);
          const id = hash('title:' + item.id);
          const label =
            anime || item.type === 'anime'
              ? '🌸 Anime'
              : c.type === 'mixed'
                ? '🆕 Novo título'
                : '📺 Série';
          if (anime || item.type === 'anime') animeIds.add(item.id);
          if (episodeFeed) episodeTitles.add(id);
          // Episode shelves refresh existing shows. Keep discovery and
          // rotation, but only a dated title shelf can announce a premiere.
          titles.push({
            id,
            show: hash(
              'series:' + clean(item.name).normalize('NFKC').toLowerCase()
            ),
            line: label + ' · ' + clean(item.name),
            released: episodeFeed ? undefined : released,
            card: titleCard,
          });
          if (!shows.has(key) || episodeFeed) shows.set(key, item);
          if (
            (initialized.has(titleGroup) && !seen.has(id)) ||
            (episodeFeed && titles.length <= 3)
          )
            priority.add(key);
        }
      }
      if (titles.length) groups.set(titleGroup, titles);
      if (movies.length) groups.set(hash('shelf:' + c.id), movies);
    }
    // Prefer specific anime and series labels over generic mixed results.
    const preferred = new Map<string, string>();
    for (const group of groups.values())
      for (const entry of group) {
        if (
          entry.line.startsWith('🌸') ||
          (!preferred.has(entry.id) && entry.line.startsWith('📺'))
        )
          preferred.set(entry.id, entry.line);
      }
    for (const group of groups.values())
      for (const entry of group) {
        entry.line = preferred.get(entry.id) ?? entry.line;
        if (episodeTitles.has(entry.id)) entry.released = undefined;
      }
    stage = 'episode metadata';
    // Reserve most slots for the least recently checked shows, even when a
    // release shelf changes on every poll. Keep the rotation across restarts.
    const oldest = [...shows.keys()].sort(
      (a, b) => (checked[a] ?? 0) - (checked[b] ?? 0)
    );
    const queue = [
      ...new Set([
        ...oldest.filter((k) => priority.has(k)).slice(0, 4),
        ...oldest,
      ]),
    ].slice(0, recap ? 360 : 12);
    for (const key of queue) {
      if (!active()) return;
      if (signal.aborted) break;
      const show = shows.get(key)!;
      checked[key] = Date.now();
      const meta = await limitedCatalog(
        uuid,
        () => engine.getMeta(show.type, show.id),
        true,
        signal
      ).catch(() => null);
      const videos = meta?.data?.videos;
      if (!videos?.length) {
        failures++;
        continue;
      }
      episodes++;
      const entries: Entry[] = [];
      const seriesKey = hash(
        'series:' + clean(show.name!).normalize('NFKC').toLowerCase()
      );
      const zeroOnly =
        animeIds.has(show.id) && videos.every((v) => v.season === 0);
      for (const v of videos) {
        if (
          (!zeroOnly && (v.season ?? 1) < 1) ||
          v.available === false ||
          !v.released ||
          !v.episode ||
          v.episode < 1 ||
          !Number.isInteger(v.episode) ||
          !Number.isInteger(v.season ?? 1)
        )
          continue;
        const released = releaseTime(releaseIso(v.released, show.id, v.season));
        if (!(released <= Date.now() && released > Date.now() - 86400000))
          continue;
        const ep = 'S' + (v.season ?? 1) + 'E' + v.episode;
        const display = zeroOnly ? 'EP ' + v.episode : ep;
        const slot = zeroOnly ? 'S1E' + v.episode : ep;
        entries.push({
          id: hash(show.id + ':' + ep),
          show: seriesKey,
          episode: v.episode,
          aliases: [hash(seriesKey + ':' + slot)],
          line: '▶️ ' + clean(show.name!) + ' · ' + display,
          released,
          card: () => ({
            title: show.name! + ' · ' + display,
            category: animeIds.has(show.id)
              ? 'Episódios de anime'
              : 'Episódios',
            subtitle: v.title ?? v.name ?? undefined,
            released,
            poster: meta?.data?.poster ?? show.poster,
            backdrop: v.thumbnail ?? meta?.data?.background ?? show.background,
            link: playerLink(
              v.id
                ? {
                    k: 'episode',
                    i: show.id,
                    t: show.type,
                    s: v.season ?? 1,
                    e: v.episode!,
                    v: v.id,
                  }
                : { k: 'series', i: show.id, t: show.type }
            ),
          }),
        });
      }
      groups.set(
        key,
        entries
          .reverse()
          .sort((a, b) => (b.released ?? 0) - (a.released ?? 0))
          .slice(0, 100)
      );
    }
    if (!active()) return;
    const summary =
      scanned +
      '/' +
      shelves.length +
      ' shelves · ' +
      shows.size +
      ' shows · ' +
      episodes +
      ' episode checks · ' +
      failures +
      ' empty or failed' +
      (signal.aborted ? ' · timed out' : '');
    if (!groups.size) {
      status = stamp() + ' · ' + summary + ' · no usable data.';
      return;
    }
    stage = 'comparison';
    // The operator's one-off recap never advances or resets the live cursor.
    if (recap) {
      if (
        signal.aborted ||
        failures ||
        scanned !== all.length ||
        episodes !== shows.size
      )
        throw Error('Incomplete recap');
      const entries = recentReleases(groups, Date.now());
      if (!entries.length) return { count: 0, summary };
      await prepareCards(entries);
      const receipts = await Promise.allSettled(
        urls.map((u) =>
          sendObservedDigest(u, entries, { kind: 'catalog', recap: true })
        )
      );
      const receipt = receipts.map((r) =>
        r.status === 'fulfilled' ? r.value : undefined
      );
      if (receipts.some((r) => r.status === 'rejected'))
        throw Error('Partial recap');
      return {
        count: entries.length,
        summary,
        receipt: urls.length === 1 ? receipt[0] : receipt,
      };
    }
    const { state, lines, entries } = updates(old, groups);
    state.started = started;
    state.checked = Object.fromEntries(
      Object.entries(checked)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3000)
    );
    stage = 'Discord delivery';
    if (lines.length) {
      await prepareCards(entries);
      const acknowledged: Record<string, string[]> = {};
      let failure: unknown;
      for (const destination of urls) {
        if (!active()) return;
        const key = hash(destination);
        const sent = new Set(old.acknowledged?.[key] ?? []);
        const pending = entries.filter((e) => !sent.has(e.id));
        if (pending.length) {
          try {
            await sendObservedDigest(destination, pending, { kind: 'catalog' });
            for (const e of pending) sent.add(e.id);
          } catch (error) {
            failure = error;
          }
        }
        acknowledged[key] = [...sent].slice(-10000);
        if (urls.length > 1)
          await save({
            ...old,
            acknowledged: { ...old.acknowledged, ...acknowledged },
          });
      }
      if (failure) throw failure;
      const committed = new Set(state.seen);
      state.acknowledged = Object.fromEntries(
        Object.entries(acknowledged).map(([key, ids]) => [
          key,
          ids.filter((id) => !committed.has(id)),
        ])
      );
      state.delivered = Date.now();
    }
    stage = 'saving snapshot';
    await save(state);
    status =
      stamp() +
      ' · ' +
      summary +
      ' · ' +
      lines.length +
      ' updates · last delivery: ' +
      (state.delivered
        ? new Date(state.delivered).toISOString()
        : 'none recorded');
  } catch (error) {
    if (recap) throw Error('Recap failed at ' + stage);
    const detail =
      error instanceof Error && /^Discord HTTP [0-9]{3}$/.test(error.message)
        ? ' (' + error.message + ')'
        : '';
    status =
      stamp() + ' · Failed at ' + stage + detail + '. Retrying next check.';
  } finally {
    busy = false;
  }
}
export function startCatalogAlerts() {
  setTimeout(() => void checkCatalogs(), 60000).unref();
  setInterval(() => void checkCatalogs(), 300000).unref();
}
