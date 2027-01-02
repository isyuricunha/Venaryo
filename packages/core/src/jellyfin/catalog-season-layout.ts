import type { AnimeRecord } from '../anime-database/types.js';
import { config } from '../config/index.js';
import { AnimeRepository } from '../db/repositories/anime.js';
import { Cache } from '../utils/cache.js';
import { IdParser } from '../utils/id-parser.js';

export type CatalogSeasonSplit = {
  sourceSeason: number;
  firstEpisode: number;
  lastEpisode?: number;
  season: number;
  laterSeasons: number[];
};
export type CatalogSeasonLayout = {
  ids: readonly string[];
  splits: readonly CatalogSeasonSplit[];
};

const positive = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const regular = (row: AnimeRecord) => row.type === 'TV' || row.type === 'ONA';
const numericId = (value: unknown) => /^[1-9]\d{0,14}$/.test(String(value));

function publicIds(row: AnimeRecord): [string, string, string] | undefined {
  const { imdbId, themoviedbId, thetvdbId } = row.ids;
  if (
    typeof imdbId === 'string' &&
    /^tt\d{1,16}$/.test(imdbId) &&
    numericId(themoviedbId) &&
    numericId(thetvdbId)
  )
    return [imdbId, `tmdb:${themoviedbId}`, `tvdb:${thetvdbId}`];
}

function parentIds(id: string, records: readonly AnimeRecord[]) {
  const matches = new Map<string, [string, string, string]>();
  for (const row of records.filter(regular)) {
    const ids = publicIds(row);
    if (ids?.includes(id)) matches.set(ids.join('|'), ids);
  }
  if (matches.size === 1) return matches.values().next().value;
}

/** Only use an explicit TMDB offset with the same parent and independent
 * agreement between IMDb and TVDB on the season and episode placement. */
export function deriveCatalogSeasonLayout(
  id: string,
  records: readonly AnimeRecord[]
): CatalogSeasonLayout | undefined {
  const ids = parentIds(id, records);
  if (!ids) return;
  const [imdb, tmdb, tvdb] = ids;
  const tmdbId = tmdb.slice(5);
  const tvdbId = tvdb.slice(5);
  const tmdbRows = records.filter(
    (row) => String(row.ids.themoviedbId) === tmdbId
  );
  if (
    tmdbRows.some(
      (row) =>
        regular(row) &&
        ((row.ids.imdbId != null && row.ids.imdbId !== imdb) ||
          (row.imdb?.id != null && row.imdb.id !== imdb) ||
          (row.ids.thetvdbId != null && String(row.ids.thetvdbId) !== tvdbId))
    )
  )
    return;

  const placements = tmdbRows.flatMap((row) => {
    const season = row.imdb?.fromSeason;
    const sourceSeason = row.tmdb?.seasonNumber;
    const firstEpisode = row.tmdb?.fromEpisode ?? 1;
    if (
      !regular(row) ||
      row.ids.imdbId !== imdb ||
      row.imdb?.id !== imdb ||
      String(row.ids.thetvdbId) !== tvdbId ||
      row.tmdb?.type === 'movie' ||
      !positive(season) ||
      row.tvdb?.seasonNumber !== season ||
      row.imdb.fromEpisode !== 1 ||
      (row.tvdb.fromEpisode ?? 1) !== 1 ||
      row.imdb.nonImdbEpisodes?.length ||
      row.tvdb.episodeMappings?.length ||
      !positive(sourceSeason) ||
      !positive(firstEpisode)
    )
      return [];
    return [{ sourceSeason, firstEpisode, season }];
  });
  const splits: CatalogSeasonSplit[] = [];
  for (const sourceSeason of new Set(
    placements.map((row) => row.sourceSeason)
  )) {
    const source = placements
      .filter((row) => row.sourceSeason === sourceSeason)
      .sort((a, b) => a.firstEpisode - b.firstEpisode);
    if (
      source[0].firstEpisode !== 1 ||
      source[0].season !== sourceSeason ||
      source.some(
        (row, i) =>
          i > 0 &&
          (row.firstEpisode <= source[i - 1].firstEpisode ||
            row.season <= source[i - 1].season)
      )
    )
      continue;
    for (const split of source.slice(1)) {
      const competing = tmdbRows.filter(
        (row) =>
          row.tmdb?.seasonNumber === sourceSeason &&
          row.tmdb.fromEpisode === split.firstEpisode
      );
      if (competing.length !== 1) continue;
      // A later offset can cap this range even when its destination is unknown.
      const next = tmdbRows.reduce((closest, row) => {
        const offset = row.tmdb?.fromEpisode;
        return row.tmdb?.seasonNumber === sourceSeason &&
          positive(offset) &&
          offset > split.firstEpisode
          ? Math.min(closest, offset)
          : closest;
      }, Infinity);
      const laterSeasons = new Set<number>();
      if (!Number.isFinite(next)) {
        // A feed may keep later seasons separate. If known newer seasons have
        // no boundary in this block, require that the feed labels them itself.
        for (const row of records) {
          const season = row.imdb?.fromSeason;
          if (
            regular(row) &&
            row.ids.imdbId === imdb &&
            row.imdb?.id === imdb &&
            positive(season) &&
            season > split.season
          )
            laterSeasons.add(season);
        }
      }
      splits.push({
        ...split,
        ...(Number.isFinite(next) && { lastEpisode: next - 1 }),
        laterSeasons: [...laterSeasons],
      });
    }
  }
  if (splits.length) return { ids, splits };
}

const layouts = () =>
  Cache.getInstance<string, CatalogSeasonLayout | null>(
    'catalog-season-layout',
    4096,
    'memory'
  );
// Retain the established correction on installations without the anime index.
const legacy: CatalogSeasonLayout = {
  ids: ['tt32639706', 'tmdb:207347'],
  splits: [
    {
      sourceSeason: 1,
      firstEpisode: 26,
      lastEpisode: 37,
      season: 2,
      laterSeasons: [],
    },
  ],
};

export async function catalogSeasonLayoutFor(
  type: string,
  id: string
): Promise<CatalogSeasonLayout | undefined> {
  if (type !== 'series' && type !== 'anime') return;
  const root = IdParser.parse(id, type);
  if (
    !root ||
    root.season != null ||
    root.episode != null ||
    !['imdbId', 'themoviedbId', 'thetvdbId'].includes(root.type)
  )
    return;
  const fallback = legacy.ids.includes(id) ? legacy : undefined;
  if (config.metadata.animeDb.levelOfDetail === 'none') return fallback;
  const cache = layouts();
  const cached = await cache.get(id);
  if (cached !== undefined) return cached ?? fallback;
  const matches = await AnimeRepository.findSearchCandidates([
    { type: root.type, value: root.value },
  ]);
  const records = matches.get(root.type + ':' + root.value) ?? [];
  const ids = parentIds(id, records);
  let layout: CatalogSeasonLayout | undefined;
  // A verified split carries all three parent IDs, so it was already visible
  // in the first lookup. Only expand candidates that have a source offset.
  if (
    ids &&
    records.some((row) => regular(row) && (row.tmdb?.fromEpisode ?? 0) > 1)
  ) {
    const groups = await AnimeRepository.findSearchCandidates([
      { type: 'imdbId', value: ids[0] },
      { type: 'themoviedbId', value: ids[1].slice(5) },
      { type: 'thetvdbId', value: ids[2].slice(5) },
    ]);
    const related = new Map(
      [...groups.values()].flat().map((row) => [row.rid, row])
    );
    layout = deriveCatalogSeasonLayout(id, [...related.values()]);
  }
  await cache.set(id, layout ?? null, 300);
  return layout ?? fallback;
}
