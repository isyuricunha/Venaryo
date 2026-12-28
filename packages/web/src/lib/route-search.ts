import { defaultParseSearch } from '@tanstack/react-router';

/** Jellyfin's opaque 32-hex IDs can consist entirely of decimal digits.
 * Keep the exact unquoted ID in links from older clients or external shares.
 * All other query values retain TanStack's native serialization semantics. */
export function parseRouteSearch(search: string): Record<string, unknown> {
  const parsed = defaultParseSearch(search) as Record<string, unknown>;
  const raw = new URLSearchParams(search);
  for (const key of ['source', 'pick', 'playlist'] as const) {
    const values = raw.getAll(key);
    if (values.length === 1 && /^[0-9]{32}$/.test(values[0]))
      parsed[key] = values[0];
  }
  return parsed;
}

/** A recommendation duration is a whole-minute inclusive ceiling, never a catalog filter. */
export const recommendationMinuteLimits = [30, 60, 90, 120] as const;

function recommendationMinutes(raw: unknown) {
  return recommendationMinuteLimits.find(
    (limit) => raw === limit || raw === String(limit)
  );
}

export function validateDiscoverSearch(search: Record<string, unknown>) {
  const section =
    search.section === 'for-you' || search.section === 'following'
      ? search.section
      : undefined;
  return {
    section,
    minutes:
      section === 'for-you' ? recommendationMinutes(search.minutes) : undefined,
  };
}
