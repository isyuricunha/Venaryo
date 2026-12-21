// Jellyfin's seven fractional zeros distinguish a calendar day from a JS instant.
const marker = 'T00:00:00.0000000Z';
const plain = /^(\d{4}-\d{2}-\d{2})(?:T00:00:00\.0000000Z)?$/;
const providerMidnight = /^(\d{4}-\d{2}-\d{2})T00:00:00\.(\d{3})Z$/;

export function releaseIso(
  value: unknown,
  id?: string,
  season?: number | null
): string | undefined {
  if (!value) return undefined;
  const raw = String(value);
  const date = new Date(raw);
  if (!Number.isFinite(date.getTime())) return undefined;
  const day = plain.exec(raw)?.[1];
  if (day) return date.toISOString().startsWith(day) ? day + marker : undefined;
  // TMDB air dates carry no time. Some adapters encode the season as
  // milliseconds to order simultaneous releases. Never round arbitrary times.
  const stamp = providerMidnight.exec(raw);
  if (
    stamp &&
    /^tmdb[:-]/i.test(id ?? '') &&
    (Number(stamp[2]) === 0 || Number(stamp[2]) === season)
  ) {
    return stamp[1] + marker;
  }
  return date.toISOString();
}

const zone = process.env.VENARYO_RELEASE_TIME_ZONE || 'UTC';
const clock = new Intl.DateTimeFormat('en-CA', {
  timeZone: zone,
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});
const starts = new Map<string, number>();

/** Date-only releases start on the instance's calendar day. Timed releases
 * (including tracker timestamps) retain their exact instant. */
export function releaseTime(iso?: string | null): number {
  if (!iso) return NaN;
  const day = plain.exec(iso)?.[1];
  if (!day || zone === 'UTC') return Date.parse(iso);
  const cached = starts.get(day);
  if (cached !== undefined) return cached;
  const utc = Date.parse(day);
  if (!Number.isFinite(utc)) return NaN;
  let at = utc;
  for (let pass = 0; pass < 2; pass++) {
    const p = Object.fromEntries(
      clock.formatToParts(at).map((x) => [x.type, Number(x.value)])
    );
    const diff =
      utc - Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    if (!diff) break;
    // When a DST gap skips midnight, use the first valid hour.
    if (pass && diff < 0 && p.hour === 1) break;
    at += diff;
  }
  if (starts.size >= 4096) starts.clear();
  starts.set(day, at);
  return at;
}
