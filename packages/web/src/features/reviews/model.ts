import type { BaseItemDto } from '@/lib/jellyfin/types';

export const names = {
  tmdb: 'TMDB',
  // eslint-disable-next-line lingui/no-unlocalized-strings -- provider name
  trakt: 'Trakt',
  anilist: 'AniList',
};
export type Source = keyof typeof names;
export type Target = { kind: 'movie' | 'series'; source: Source; id: string };
export type Review = {
  source: Source;
  id: string;
  text: string;
  revision: string;
  author: string;
  timestamp: number;
  spoiler: boolean;
  rating: number | null;
};
export type Page = { items: Review[]; more: boolean };

/** A failed page waits for the explicit retry control, even after its filter changes. */
export function reviewPageEnabled(
  filter: string,
  source: Source,
  status: 'pending' | 'success' | 'error'
) {
  return status !== 'error' && (filter === 'all' || filter === source);
}

export function reviewTargets(
  item: BaseItemDto,
  trakt: boolean,
  season?: BaseItemDto
): Target[] {
  if (item.Type !== 'Movie' && item.Type !== 'Series') return [];
  const kind = item.Type === 'Movie' ? 'movie' : 'series';
  const ids = item.ProviderIds ?? {};
  const numeric = (id?: string | null) =>
    id && /^[1-9]\d{0,8}$/.test(id) ? id : undefined;
  const imdb = ids.Imdb && /^tt\d{7,10}$/.test(ids.Imdb) ? ids.Imdb : undefined;
  const result: Target[] = [];
  function add(source: Source, id?: string) {
    if (id) result.push({ kind, source, id });
  }
  add('tmdb', numeric(ids.Tmdb) ?? imdb);
  if (trakt) add('trakt', numeric(ids.Trakt) ?? imdb);
  // Do not mix the anime IDs of different seasons in one result.
  const selected =
    kind === 'series' && item.Id && season?.SeriesId === item.Id
      ? season.ProviderIds
      : null;
  const anime = selected?.MyAnimeList || selected?.AniList ? selected : ids;
  const mal = numeric(anime.MyAnimeList);
  add('anilist', numeric(anime.AniList) ?? (mal ? `mal:${mal}` : undefined));
  return result;
}

export function translationLanguage(locale: string) {
  const base = locale.split('-')[0]!;
  return base === 'zh' ? 'zh-CN' : base === 'nb' ? 'no' : base;
}

export function reviewList(pages: (Page | undefined)[], recent: boolean) {
  // A provider may repeat a review near the top of its next page.
  // Retain the first page and position even when the repeated row is earlier
  // in the round-robin scan. Its page is also where translations are verified.
  const owners = new Map<string, number>();
  pages.forEach((page, index) => {
    page?.items.forEach((item) => {
      const key = item.source + ':' + item.id;
      if (!owners.has(key)) owners.set(key, index);
    });
  });
  const seen = new Set<string>();
  // Alternate sources so the provider with the longest page doesn't dominate.
  const result: Array<{ item: Review; index: number }> = [];
  const count = Math.max(0, ...pages.map((p) => p?.items.length ?? 0));
  for (let i = 0; i < count; i++) {
    pages.forEach((page, index) => {
      const item = page?.items[i];
      if (!item) return;
      const key = item.source + ':' + item.id;
      if (owners.get(key) !== index || seen.has(key)) return;
      seen.add(key);
      result.push({ item, index });
    });
  }
  if (recent) result.sort((a, b) => b.item.timestamp - a.item.timestamp);
  return result;
}
