import type { MetaPreview } from '../db/schemas.js';

function words(value: unknown, max: number): string {
  return typeof value === 'string' && value.length <= max
    ? value
        .normalize('NFKD')
        .replace(/\p{M}/gu, '')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim()
    : '';
}

const withoutArticle = (label: string) =>
  label.replace(/^(?:o|a|os|as|the|an) /, '');
const publicId =
  /^(?:tt\d{1,18}|(?:tmdb|tvdb|mal|anilist|anidb|kitsu):\d{1,18})$/i;
const yearLabel = '(?:18|19|20|21)\\d{2}';
const releaseYear = new RegExp(`^(${yearLabel})(?:$|[^0-9])`);
const queryYear = new RegExp(`^(.+) (${yearLabel})$`);

enum Relevance {
  Unknown,
  MultiWordPrefix,
  WordPrefix,
  Words,
  Phrase,
  Leading,
  ExactWithoutArticle,
  Exact,
  PublicId,
}

/** Only asserted display labels and release year may influence title order. */
export interface CatalogSearchLabels {
  labels: string[];
  year?: string;
  id?: string;
}

export function catalogSearchLabels(item: MetaPreview): CatalogSearchLabels {
  const aliases = Array.isArray(item.aliases) ? item.aliases.slice(0, 12) : [];
  return {
    labels: [
      ...new Set(
        [item.name, item.originalTitle, ...aliases]
          .map((v) => words(v, 256))
          .filter(Boolean)
      ),
    ],
    year: releaseYear.exec(String(item.releaseInfo ?? '').slice(0, 16))?.[1],
    id:
      item.id.length <= 32 && publicId.test(item.id)
        ? item.id.toLowerCase()
        : undefined,
  };
}

function labelRelevance(
  label: string,
  query: string,
  bareQuery: string,
  tokens: readonly string[],
  exactOnly: boolean
): Relevance {
  if (label === query) return Relevance.Exact;
  if (bareQuery.length < 2 || !label.includes(tokens[0]))
    return Relevance.Unknown;
  const bareLabel = withoutArticle(label);
  if (bareLabel === bareQuery) return Relevance.ExactWithoutArticle;
  if (exactOnly) return Relevance.Unknown;
  if (label.startsWith(query + ' ') || bareLabel.startsWith(bareQuery + ' '))
    return Relevance.Leading;
  if (` ${label} `.includes(` ${bareQuery} `)) return Relevance.Phrase;
  const parts = label.split(' ');
  if (tokens.every((word) => parts.includes(word))) return Relevance.Words;
  const last = tokens[tokens.length - 1];
  if (
    last.length >= 2 &&
    tokens.every(
      (word, i) => i === tokens.length - 1 || parts.includes(word)
    ) &&
    parts.some((word) => word.startsWith(last))
  )
    return Relevance.WordPrefix;
  // Keep partial input discoverable on browse shelves, but rank it below a
  // match with completed words. All prefixes must occur in one asserted label.
  if (
    tokens.length > 1 &&
    tokens.every((prefix) => parts.some((word) => word.startsWith(prefix)))
  )
    return Relevance.MultiWordPrefix;
  return Relevance.Unknown;
}

/** Compile once per request. Provider results without local evidence keep
 * their relative order instead of being discarded or guessed from descriptions. */
export function catalogSearchRanker(term: string) {
  const query = words(term, 128);
  if (query.length < 2 || query.split(' ').length > 12) return undefined;
  const id = term.trim().toLowerCase();
  const bareQuery = withoutArticle(query);
  const tokens = bareQuery.split(' ');
  const withYear = queryYear.exec(query);
  const yearQuery = withYear?.[1];
  const bareYearQuery = yearQuery ? withoutArticle(yearQuery) : undefined;
  const yearTokens = bareYearQuery?.split(' ');
  return (
    { labels, year, id: labelId }: CatalogSearchLabels,
    exactOnly = false
  ): number => {
    if (labelId === id) return Relevance.PublicId;
    let best =
      !exactOnly && year === query ? Relevance.WordPrefix : Relevance.Unknown;
    for (const label of labels) {
      best = Math.max(
        best,
        labelRelevance(label, query, bareQuery, tokens, exactOnly)
      );
      if (
        withYear &&
        year === withYear[2] &&
        yearQuery &&
        bareYearQuery &&
        yearTokens
      )
        best = Math.max(
          best,
          labelRelevance(label, yearQuery, bareYearQuery, yearTokens, exactOnly)
        );
      if (best === Relevance.Exact) break;
    }
    return best;
  };
}

export type CatalogSearchScore = (item: MetaPreview) => number;

export function catalogSearchScorer(
  term: string
): CatalogSearchScore | undefined {
  const rank = catalogSearchRanker(term);
  if (!rank) return;
  const scores = new WeakMap<MetaPreview, number>();
  return (item) => {
    const known = scores.get(item);
    if (known !== undefined) return known;
    const score = rank(catalogSearchLabels(item));
    scores.set(item, score);
    return score;
  };
}

/** Keep input order within each rank. A bounded lookup retains at most
 * `limit` candidates per band, including when an exact match arrives last. */
export function rankCatalogSearch<T>(
  items: Iterable<T>,
  score: (item: T) => number,
  limit = Infinity,
  includeUnknown = true
): T[] {
  const bands: T[][] = Array.from({ length: Relevance.PublicId + 1 }, () => []);
  for (const item of items) {
    const level = score(item);
    if (!level && !includeUnknown) continue;
    const band = bands[level];
    if (band.length < limit) band.push(item);
  }
  return bands.reverse().flat().slice(0, limit);
}

/**
 * Some browsable catalogs accept "search" but send the popular shelf even
 * for unrelated terms. Only narrow a bulk, mostly unrelated response. Small
 * responses and dedicated search providers may rely on translated aliases.
 */
export function relevantCatalogHits(
  items: MetaPreview[],
  term: string,
  browsable: boolean,
  score = catalogSearchScorer(term)
): MetaPreview[] {
  if (!browsable || items.length < 10 || !score) return items;
  const hits = items.filter((item) => score(item) > Relevance.Unknown);
  return hits.length * 2 < items.length ? hits : items;
}
