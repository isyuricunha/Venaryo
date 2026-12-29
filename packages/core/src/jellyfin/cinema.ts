import pLimit from 'p-limit';
import { IdMappingDataset } from '../metadata/id-mappings.js';
import type { ReleaseDate, TMDBMetadata } from '../metadata/tmdb.js';
import { Cache } from '../utils/cache.js';
import { IdParser } from '../utils/id-parser.js';
import { cinemaWindow } from './cinema-window.js';

const pool = pLimit(8);
const cache = Cache.getInstance<string, ReleaseDate[]>(
  'cinema-dates',
  4096,
  'memory'
);
const pending = new Map<string, Promise<ReleaseDate[]>>();

async function fetchDates(tmdb: TMDBMetadata, id: string) {
  const cached = await cache.get(id);
  if (cached) return cached;
  let movie = Number(id);
  if (id.startsWith('tt')) {
    const mapped = IdMappingDataset.getInstance().resolve('movie', {
      imdbId: id,
    });
    movie =
      mapped.tmdbId ??
      Number(await tmdb.convertToTmdbId(IdParser.parse(id, 'movie')!));
  }
  const dates = await tmdb.getReleaseDates(movie);
  const released = dates.some(
    (d) =>
      (d.type === 4 || d.type === 5) && Date.parse(d.release_date) <= Date.now()
  );
  await cache.set(id, dates, released ? 7 * 86400 : 43200);
  return dates;
}

export async function cinemaNotice(tmdb: TMDBMetadata, id: string) {
  let task = pending.get(id);
  if (!task) {
    if (pool.pendingCount >= 128) return null;
    task = pool(() => fetchDates(tmdb, id)).finally(() => pending.delete(id));
    pending.set(id, task);
  }
  try {
    return cinemaWindow(await task);
  } catch {
    // Missing mappings and unavailable metadata are not evidence of a cinema run.
    return null;
  }
}
