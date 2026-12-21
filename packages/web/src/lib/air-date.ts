/**
 * Jellyfin stores a date without a time as midnight UTC, written with seven
 * zeroes; a time from a JavaScript server has three, so its midnight is real.
 */
export function dateOnly(iso: string): boolean {
  return !iso.includes('T') || /T00:00:00(\.0{7})?Z$/.test(iso);
}

/** The local day something airs; a date without a time keeps its own day. */
export function airDay(iso: string): Date {
  const at = new Date(iso);
  return dateOnly(iso)
    ? new Date(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate())
    : new Date(at.getFullYear(), at.getMonth(), at.getDate());
}

/** Compare a date-only premiere with local midnight, never the prior evening. */
export function premiereTime(iso: string): number {
  return dateOnly(iso) ? airDay(iso).getTime() : Date.parse(iso);
}
