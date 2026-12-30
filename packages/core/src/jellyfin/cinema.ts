import pLimit from 'p-limit';
import { IdMappingDataset } from '../metadata/id-mappings.js';
import { TMDBLookupHttpError, type TMDBMetadata } from '../metadata/tmdb.js';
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
const schedules = Cache.getInstance<string, CinemaSchedule | null>(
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
  if (pool.pendingCount >= batch) throw new Error('Cinema lookup queue full');
  const task = pool(read).finally(() => pending.delete(key));
  pending.set(key, task);
  return task;
}

// A real TMDB not-found response describes one ID, not a provider outage.
async function lookupOrMissing<T>(
  read: () => Promise<T>
): Promise<T | undefined> {
  try {
    return await read();
  } catch (error) {
    if (error instanceof TMDBLookupHttpError && error.status === 404)
      return undefined;
    throw error;
  }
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
    const canonical = await lookupOrMissing(() => tmdb.findTmdbId(parsed));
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

type Lookup =
  | { kind: 'answer'; notice: ReturnType<typeof cinemaWindow> }
  | { kind: 'unknown' }
  | { kind: 'unavailable' };

async function resolveNotice(tmdb: TMDBMetadata, id: string): Promise<Lookup> {
  try {
    const key = await movieId(tmdb, id);
    if (!key) return { kind: 'unknown' };
    // A warm ID and an in-flight duplicate must never queue behind unrelated
    // titles. Both IMDb and TMDB cards consult the same canonical schedule.
    const cached = await schedules.get(key);
    // A valid response with no relevant dates is still unknown. Cache the
    // absence briefly, rather than assert that the title is no longer theatrical.
    if (cached === null) return { kind: 'unknown' };
    const schedule =
      cached ??
      (await loadOnce(pendingSchedules, key, async () => {
        const dates = await lookupOrMissing(() =>
          tmdb.getReleaseDates(Number(key))
        );
        const summary = dates && cinemaSchedule(dates);
        if (!summary) {
          if (!dates || !dates.some(({ type }) => [2, 3, 4, 5].includes(type)))
            await schedules.set(key, null, 300);
          return undefined;
        }
        const released =
          summary.release && releaseTime(summary.release.date) <= Date.now();
        await schedules.set(
          key,
          summary,
          released ? 7 * 86400 : summary.from === null ? 900 : 12 * 3600
        );
        return summary;
      }));
    return schedule === undefined
      ? { kind: 'unknown' }
      : { kind: 'answer', notice: cinemaWindow(schedule) };
  } catch {
    // Transport failure and a saturated shared queue are transient, not negatives.
    return { kind: 'unavailable' };
  }
}

/** null: a successful lookup without an active notice; undefined: inconclusive. */
export async function cinemaNotice(tmdb: TMDBMetadata, id: string) {
  const result = await resolveNotice(tmdb, id);
  return result.kind === 'answer' ? result.notice : undefined;
}

/** Keep the existing per-ID map, but distinguish an unavailable service from
 * known titles without sufficient metadata. A valid empty batch must not
 * discard unrelated titles still queued by a client. */
export async function cinemaNotices(tmdb: TMDBMetadata | null, ids: string[]) {
  const notices: Record<string, ReturnType<typeof cinemaWindow>> = {};
  if (!tmdb) return { status: 503, notices } as const;
  const results = await Promise.all(ids.map((id) => resolveNotice(tmdb, id)));
  results.forEach((result, index) => {
    if (result.kind === 'answer') notices[ids[index]] = result.notice;
  });
  return {
    status: results.every((result) => result.kind === 'unavailable')
      ? 503
      : 200,
    notices,
  } as const;
}
