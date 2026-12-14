import type { MetaPreview } from '../db/schemas.js';

function words(value: unknown): string {
  return typeof value === 'string'
    ? value
        .normalize('NFKD')
        .replace(/\p{M}/gu, '')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim()
    : '';
}

/**
 * Some browsable catalogs accept "search" but send the popular shelf even
 * for unrelated terms. Only narrow a bulk, mostly unrelated response. Small
 * responses and dedicated search providers may rely on translated aliases.
 */
export function relevantCatalogHits(
  items: MetaPreview[],
  term: string,
  browsable: boolean
): MetaPreview[] {
  if (!browsable || items.length < 10 || term.length > 128) return items;
  const query = words(term).replace(/^(?:o|a|os|as|the|an) /, '');
  if (query.length < 2) return items;
  const tokens = query.split(' ');
  const hits = items.filter((item) => {
    const titles = [
      item.name,
      item.originalTitle,
      item.id,
      String(item.releaseInfo ?? ''),
    ];
    if (Array.isArray(item.aliases)) titles.push(...item.aliases.slice(0, 12));
    const text = ' ' + titles.map(words).join(' ');
    return tokens.every((word) => text.includes(' ' + word));
  });
  return hits.length * 2 < items.length ? hits : items;
}
