import type { BaseItemDto } from './types';

type CatalogItem = BaseItemDto & { VenaryoRequestedItemId?: unknown };

/** Resolve only IDs explicitly requested in this viewer-scoped lookup. The
 * extra ID is echoed by the server, never inferred from a name, URL or row
 * position. An incomplete or contradictory response must stay unresolved. */
export function requestedCatalogItems(
  rows: readonly CatalogItem[],
  requested: readonly string[],
  canonical: boolean
): Map<string, BaseItemDto> {
  const wanted = new Set(requested);
  const invalid = new Set<string>();
  const result = new Map<string, BaseItemDto>();
  for (const row of rows) {
    if (!row.Id) continue;
    const keys = canonical ? [row.Id, row.VenaryoRequestedItemId] : [row.Id];
    for (const key of keys) {
      if (typeof key !== 'string' || !wanted.has(key) || invalid.has(key))
        continue;
      const prior = result.get(key);
      if (prior && (prior.Id !== row.Id || prior.Type !== row.Type)) {
        result.delete(key);
        invalid.add(key);
      } else if (!prior) result.set(key, row);
    }
  }
  return result;
}

/** A stale season/episode URL may point at an alias. Accept only a member of
 * the authenticated show's *returned* child list, never an arbitrary item. */
export function canonicalChildId(
  requested: string | undefined,
  children: readonly BaseItemDto[],
  lookup: ReadonlyMap<string, BaseItemDto> | undefined,
  type: 'Season' | 'Episode'
): string | undefined {
  if (!requested) return;
  if (children.some((row) => row.Id === requested && row.Type === type))
    return requested;
  const row = lookup?.get(requested);
  return row?.Id &&
    row.Type === type &&
    children.some((child) => child.Id === row.Id && child.Type === type)
    ? row.Id
    : undefined;
}
