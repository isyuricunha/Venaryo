import pLimit from 'p-limit';
import { IdMappingDataset } from '../metadata/id-mappings.js';
import type { TMDBMetadata } from '../metadata/tmdb.js';
import { Cache } from '../utils/cache.js';
import { IdParser } from '../utils/id-parser.js';
import {
  cinemaSchedule,
  cinemaWindow,
  type CinemaSchedule,
} from './cinema-window.js';
import { releaseTime } from './release-date.js';

// One batch in flight, one waiting. This optional decoration must not build
// a minutes-long backlog when a catalog or upstream is slow.
const batch = 8;
const pool = pLimit(batch);
const idPattern = /^[1-9]\d{0,8}$/;
const schedules = Cache.getInstance<string, CinemaSchedule>(
  'cinema-schedules',
  4096,
  'memory'
);
const aliases = Cache.getInstance<string, string | null>(
  'cinema-aliases',
  4096,
  'memory'
);
const pendingIds = new Map<string, Promise<string | undefined>>();
const pendingSchedules = new Map<string, Promise<CinemaSchedule | undefined>>();

async function loadOnce<T>(
  pending: Map<string, Promise<T | undefined>>,
  key: string,
  read: () => Promise<T | undefined>
): Promise<T | undefined> {
  const existing = pending.get(key);
  if (existing) return existing;
  if (pool.pendingCount >= batch) return undefined;
  const task = pool(read).finally(() => pending.delete(key));
  pending.set(key, task);
  return task;
}

async function movieId(tmdb: TMDBMetadata, id: string) {
  if (idPattern.test(id)) return id;
  if (!/^tt\d{7,10}$/.test(id)) return undefined;
  const mapped = IdMappingDataset.getInstance().resolve('movie', {
    imdbId: id,
  }).tmdbId;
  if (mapped) return String(mapped);
  const cached = await aliases.get(id);
  if (cached !== undefined) return cached ?? undefined;
  return loadOnce(pendingIds, id, async () => {
    const parsed = IdParser.parse(id, 'movie');
    if (!parsed) return undefined;
    const canonical = await tmdb.findTmdbId(parsed);
    if (canonical === undefined) {
      // A valid empty lookup need not hit TMDB again on every card mount.
      // Keep it inconclusive on the wire and expire it quickly; new mappings
      // may appear later. Actual upstream errors never populate this cache.
      await aliases.set(id, null, 300);
      return undefined;
    }
    if (!idPattern.test(canonical)) return undefined;
    await aliases.set(id, canonical, 12 * 3600);
    return canonical;
  });
}

/** null: confirmed lookup, no active notice; undefined: inconclusive, retry later.
 * JSON omits undefined entries, preserving the batch's successful siblings. */
export async function cinemaNotice(tmdb: TMDBMetadata, id: string) {
  try {
    const key = await movieId(tmdb, id);
    if (!key) return undefined;
    // A warm ID and an in-flight duplicate must never queue behind unrelated
    // titles. Both IMDb and TMDB cards consult the same canonical schedule.
    const cached = await schedules.get(key);
    const schedule =
      cached ??
      (await loadOnce(pendingSchedules, key, async () => {
        const summary = cinemaSchedule(await tmdb.getReleaseDates(Number(key)));
        if (!summary) return undefined;
        const released =
          summary.release && releaseTime(summary.release.date) <= Date.now();
        await schedules.set(key, summary, released ? 7 * 86400 : 12 * 3600);
        return summary;
      }));
    return schedule === undefined ? undefined : cinemaWindow(schedule);
  } catch {
    // A failed provider or lookup is not proof that a title has no warning.
    return undefined;
  }
}
