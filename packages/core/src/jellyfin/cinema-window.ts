import type { ReleaseDate } from '../metadata/tmdb.js';
import { releaseTime } from './release-date.js';

const day = 86400000;

// Use the first worldwide theatrical run, so a re-release can't revive a warning.
export function cinemaWindow(dates: ReleaseDate[], now = Date.now()) {
  let theatrical = Infinity;
  let home = Infinity;
  let format: 'digital' | 'physical' = 'physical';
  let date: string | undefined;
  for (const entry of dates) {
    const iso = entry.release_date.slice(0, 10);
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(iso) ||
      !Number.isFinite(Date.parse(iso)) ||
      new Date(iso).toISOString().slice(0, 10) !== iso
    )
      continue;
    const at = releaseTime(iso);
    if (entry.type === 2 || entry.type === 3)
      theatrical = Math.min(theatrical, at);
    if (
      (entry.type === 4 || entry.type === 5) &&
      (at < home || (at === home && entry.type === 4))
    ) {
      home = at;
      date = iso;
      format = entry.type === 4 ? 'digital' : 'physical';
    }
  }
  const until = Math.min(home, theatrical + 180 * day);
  if (theatrical > now || now >= until) return null;
  return { until, release: date ? { date, format } : null };
}
