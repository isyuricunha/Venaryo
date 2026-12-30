import type { ReleaseDate } from '../metadata/tmdb.js';
import { releaseTime } from './release-date.js';

const day = 86400000;
const datePattern =
  /^(\d{4}-\d{2}-\d{2})(?:T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d))?$/;
type HomeRelease = { date: string; format: 'digital' | 'physical' };

export type CinemaSchedule = {
  from: number | null;
  until: number | null;
  release: HomeRelease | null;
};

// TMDB's release dates describe calendar days by territory, not a single
// streaming start instant. Keep the supplied day, including west of UTC.
function calendarDay(raw: string): string | undefined {
  const iso = datePattern.exec(raw)?.[1];
  if (!iso) return undefined;
  const at = Date.parse(iso);
  return Number.isFinite(at) && new Date(at).toISOString().startsWith(iso)
    ? iso
    : undefined;
}

// Only the two earliest worldwide milestones affect the badge. Keep that
// small summary rather than caching and re-scanning every country's entries.
export function cinemaSchedule(
  dates: ReleaseDate[]
): CinemaSchedule | undefined {
  let theatrical: string | undefined;
  let release: HomeRelease | null = null;
  for (const entry of dates) {
    if (![2, 3, 4, 5].includes(entry.type)) continue;
    const date = calendarDay(entry.release_date);
    // A malformed relevant row may hide an earlier theatrical/home release.
    // Do not turn its absence into an affirmative badge.
    if (!date) return undefined;
    if (entry.type === 2 || entry.type === 3) {
      if (!theatrical || date < theatrical) theatrical = date;
    } else if (
      !release ||
      date < release.date ||
      (date === release.date && entry.type === 4)
    ) {
      release = { date, format: entry.type === 4 ? 'digital' : 'physical' };
    }
  }
  // An empty or premiere-only list provides no evidence of either window.
  if (!theatrical)
    return release ? { from: null, until: null, release } : undefined;
  // Preserve a 180-calendar-day cap even when the configured zone crosses DST.
  const capDay = new Date(Date.parse(theatrical) + 180 * day)
    .toISOString()
    .slice(0, 10);
  return {
    from: releaseTime(theatrical),
    until: releaseTime(
      release && release.date < capDay ? release.date : capDay
    ),
    release,
  };
}

export function cinemaWindow(schedule: CinemaSchedule, now = Date.now()) {
  const { from, until, release } = schedule;
  if (from === null || until === null || from > now || now >= until)
    return null;
  return { until, release };
}
