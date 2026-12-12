import { config } from '../config/index.js';
import type { MetaPreview } from '../db/schemas.js';
import { AnimeRepository } from '../db/repositories/anime.js';
import { AnimeType, type AnimeRecord } from '../anime-database/types.js';
import { IdMappingDataset } from '../metadata/id-mappings.js';
import { IdParser, type ParsedId } from '../utils/id-parser.js';
import { defaultVideoIdOf } from './dto.js';

const PARENT_TYPES = new Set(['imdbId', 'themoviedbId', 'thetvdbId']);
export const SEARCH_IDENTITY_BUDGET = 512;

export interface SearchIdentity {
  key: string;
  parent: boolean;
}

function titleKey(value: string | null | undefined): string {
  return (value ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function yearOf(item: MetaPreview): number | undefined {
  const year = /^(\d{4})(?:$|[^0-9])/.exec(String(item.releaseInfo ?? ''));
  return year ? Number(year[1]) : undefined;
}

/** Resolve only exact database identities. Never collapse by title alone or by
 * a shared parent IMDb ID: different anime cours can carry that same ID. */
export function animeSearchIdentity(
  item: MetaPreview,
  parsed: ParsedId,
  records: readonly AnimeRecord[]
): SearchIdentity | undefined {
  const parent = PARENT_TYPES.has(parsed.type);
  const year = yearOf(item);
  const candidates = records.filter(
    (record) =>
      String(record.ids[parsed.type]) === String(parsed.value) &&
      (item.type === 'movie'
        ? record.type === AnimeType.MOVIE
        : record.type !== AnimeType.MOVIE)
  );
  const compatible = candidates.filter(
    (record) =>
      year === undefined ||
      record.animeSeason?.year == null ||
      year === record.animeSeason.year
  );
  if (!parent) {
    if (compatible.length !== 1) return undefined;
    return {
      key: `${item.type}|anime-record:${compatible[0].rid}`,
      parent: false,
    };
  }
  // A parent show ID is not a season-specific ID. Require a known title and
  // year (when supplied), and only associate the beginning of the show with
  // its parent preview. A sequel or split cour is never swallowed by it.
  const names = [titleKey(item.name), titleKey(item.originalTitle)].filter(
    Boolean
  );
  const matching = compatible.filter((record) => {
    const titles = new Set(
      [record.title, ...(record.synonyms ?? [])].map(titleKey).filter(Boolean)
    );
    if (!names.some((name) => titles.has(name))) return false;
    if (item.type === 'movie') return true;
    const seasons = [
      record.imdb?.fromSeason,
      record.tvdb?.seasonNumber,
      record.tmdb?.seasonNumber,
    ];
    const starts = [
      record.imdb?.fromEpisode,
      record.tvdb?.fromEpisode,
      record.tmdb?.fromEpisode,
    ];
    return (
      seasons.some((s) => s === 1) &&
      seasons.every((s) => s == null || s === 1 || s === 'a') &&
      starts.every((e) => e == null || e === 1)
    );
  });
  return matching.length === 1
    ? { key: `${item.type}|anime-record:${matching[0].rid}`, parent: true }
    : undefined;
}

export interface SearchIdentityDependencies {
  animeCandidates(
    parsed: readonly ParsedId[]
  ): Promise<ReadonlyMap<string, readonly AnimeRecord[]>>;
  mappedImdb(parsed: ParsedId): string | undefined;
  coverage(item: MetaPreview): ReadonlySet<string>;
  canOpen(item: MetaPreview): boolean;
}

function exactKey(item: MetaPreview): string {
  return `${item.type}|${item.id}`;
}

function canGroup(item: MetaPreview): ParsedId | null {
  if (
    item.collection ||
    defaultVideoIdOf(item) ||
    !['movie', 'series', 'anime'].includes(item.type)
  )
    return null;
  const parsed = IdParser.parse(item.id, item.type);
  return parsed && !parsed.season && !parsed.episode ? parsed : null;
}

/** Keep stable first-group placement, original descriptors and all candidates
 * with distinct declared resource coverage. Lookup failures fail open. */
export async function deduplicateSearchPreviews(
  items: readonly MetaPreview[],
  deps: SearchIdentityDependencies,
  limit: number
): Promise<MetaPreview[]> {
  const seen = new Set<string>();
  const ordered = items.filter((item) => {
    const key = exactKey(item);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const parsed = ordered.slice(0, SEARCH_IDENTITY_BUDGET).map(canGroup);
  const valid = parsed.filter((value): value is ParsedId => value !== null);
  let records: ReadonlyMap<string, readonly AnimeRecord[]>;
  try {
    records = await deps.animeCandidates(valid);
  } catch {
    // Never degrade an unavailable mapping database to fuzzy matching.
    return ordered.slice(0, limit);
  }
  const identities = parsed.map((id, index): SearchIdentity | undefined => {
    if (!id) return undefined;
    const item = ordered[index];
    try {
      const candidates = records.get(`${id.type}:${id.value}`) ?? [];
      if (candidates.length) return animeSearchIdentity(item, id, candidates);
      if (!PARENT_TYPES.has(id.type) || item.type === 'anime') return undefined;
      const imdb =
        id.type === 'imdbId' ? String(id.value) : deps.mappedImdb(id);
      if (!imdb || !/^tt\d+$/.test(imdb)) return undefined;
      return { key: `${item.type}|imdb:${imdb}`, parent: true };
    } catch {
      return undefined;
    }
  });
  const groups = new Map<
    string,
    {
      identity: SearchIdentity;
      index: number;
      coverage: ReadonlySet<string>;
    }[]
  >();
  const output: (MetaPreview | undefined)[] = [];
  for (const [i, item] of ordered.entries()) {
    const identity = identities[i];
    if (!identity || !deps.canOpen(item)) {
      output.push(item);
      continue;
    }
    const coverage = deps.coverage(item);
    const group = groups.get(identity.key) ?? [];
    const covers = (a: ReadonlySet<string>, b: ReadonlySet<string>) =>
      [...b].every((key) => a.has(key));
    // Do not replace a parent show with a season-specific descriptor.
    const existing = group.find(
      (candidate) =>
        covers(candidate.coverage, coverage) &&
        (candidate.identity.parent || !identity.parent)
    );
    if (existing) continue;
    const replaced = group.filter(
      (candidate) =>
        covers(coverage, candidate.coverage) &&
        (identity.parent || !candidate.identity.parent)
    );
    const index = replaced.length
      ? Math.min(...replaced.map((candidate) => candidate.index))
      : output.length;
    for (const candidate of replaced) output[candidate.index] = undefined;
    output[index] = item;
    groups.set(identity.key, [
      ...group.filter((candidate) => !replaced.includes(candidate)),
      { identity, index, coverage },
    ]);
  }
  return output
    .filter((item): item is MetaPreview => item !== undefined)
    .slice(0, limit);
}

export function catalogSearchIdentityDependencies(
  engine: Pick<
    import('../main/index.js').AIOStreams,
    'titleResourceCoverage' | 'canGetMeta'
  >
): SearchIdentityDependencies {
  return {
    animeCandidates: (parsed) =>
      config.metadata.animeDb.levelOfDetail === 'none'
        ? Promise.resolve(new Map())
        : AnimeRepository.findSearchCandidates(parsed),
    mappedImdb: (parsed) =>
      config.metadata.idMappings.enabled
        ? IdMappingDataset.getInstance().imdbIdFor(
            parsed.mediaType === 'movie' ? 'movie' : 'series',
            parsed.type === 'thetvdbId' ? 'tvdb' : 'tmdb',
            Number(parsed.value)
          )
        : undefined,
    coverage: (item) => engine.titleResourceCoverage(item.type, item.id),
    canOpen: (item) => engine.canGetMeta(item.type, item.id),
  };
}
