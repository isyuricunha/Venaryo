import type { BaseItemDto } from './types';

export interface TitleCard {
  item: BaseItemDto;
  alternatives: BaseItemDto[];
}

export type TitleGrouping = boolean | 'canonical';

/** A negotiated server has already decided which works match. Never use a
 * name, year, artwork, or unrelated provider's ID as a second identity pass. */
export function titleGrouping(
  canonical: boolean,
  legacyGrouping: boolean
): TitleGrouping {
  return canonical ? 'canonical' : legacyGrouping;
}

function canonicalCards(items: readonly BaseItemDto[]): TitleCard[] {
  const cards: TitleCard[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    // Preserve unknown records and distinct media types (e.g. an episode
    // versus a show). Collapse a repeat of one server-projected item only.
    if (item.Id && item.Type) {
      const key = item.Type + ':' + item.Id;
      if (seen.has(key)) continue;
      seen.add(key);
    }
    cards.push({ item, alternatives: [] });
  }
  return cards;
}

function normalize(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/(\p{Script=Latin})\p{M}+/gu, '$1')
    .normalize('NFC')
    .toLowerCase()
    .replace(
      /(?:\s*[\[(](?:l|d|leg|dub|legendad[oa]|dublad[oa])[\])])+\s*$/u,
      ''
    )
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim();
}

function namesOf(item: BaseItemDto) {
  const names = new Set<string>();
  // Series and split cours may reuse an original show title.
  const titles =
    item.Type === 'Series' && item.Name
      ? [item.Name]
      : [item.Name, item.OriginalTitle];
  for (const title of titles) {
    if (!title || title.length > 512) continue;
    names.add(normalize(title));
    // A bilingual label such as "Os Vingadores: The Avengers". Never
    // generically strip subtitles, season numbers, parts or edition names.
    const bilingual = /^(?:os?|as?)\s+[^:]+:\s*(the\s+[^:]+)$/iu.exec(title);
    if (bilingual) names.add(normalize(bilingual[1]));
  }
  names.delete('');
  return names;
}

function providerKeys(item: BaseItemDto) {
  const ids = new Map<string, string>();
  for (const [raw, value] of Object.entries(item.ProviderIds ?? {})) {
    const key = raw.toLowerCase();
    if (
      !/^(?:imdb|tmdb|tvdb|myanimelist|kitsu|anilist|anidb|simkl|trakt)$/.test(
        key
      )
    )
      continue;
    const id = String(value ?? '').trim();
    if ((key === 'imdb' ? /^tt\d{1,18}$/ : /^[1-9]\d{0,17}$/).test(id))
      ids.set(key, id);
  }
  return ids;
}

// A TMDB show may also identify individual seasons, specials or split cours.
// Those still need a matching title, even within the same premiere year.
function separatePart(item: BaseItemDto): boolean {
  if (
    item.SeasonId ||
    item.ParentIndexNumber != null ||
    item.IndexNumber != null
  )
    return true;
  return [item.Name, item.OriginalTitle].some(
    (name) =>
      name &&
      (/\b(?:season|temporada|cour|part|parte|ova|oad|ona|specials?|especial|especiais|recap|s\d+|pt\s*\d+|vol(?:ume)?\s*\d+)\b|\b(?:ii|iii|iv|v|vi|vii|viii|ix|x|\d+)$/u.test(
        normalize(name)
      ) ||
        /第[0-9０-９一二三四五六七八九十]+[期季部]|前編|後編|特别篇|特別編/u.test(
          name
        ))
  );
}

function priority(item: BaseItemDto) {
  const state = item.UserData;
  if (state?.PlaybackPositionTicks) return 4;
  if (state?.IsFavorite) return 3;
  if (state?.Played) return 2;
  return providerKeys(item).size ? 1 : 0;
}

/**
 * Server-canonical results share one route to all of their versions. Older
 * AIO servers group visible cards only, retaining the individual variants.
 * Never rewrite the API page, paging offsets, or cached objects.
 */
export function titleCards(
  items: readonly BaseItemDto[],
  group: TitleGrouping = true
): TitleCard[] {
  if (group === 'canonical') return canonicalCards(items);
  const cards: TitleCard[] = [];
  if (!group) return items.map((item) => ({ item, alternatives: [] }));
  const seen = new Set<string>();
  const index = new Map<string, Set<TitleCard>>();
  const identifiers = new Map<TitleCard, Map<string, string>>();
  for (const item of items) {
    const year = item.ProductionYear;
    if (!item.Id || (item.Type !== 'Movie' && item.Type !== 'Series')) {
      cards.push({ item, alternatives: [] });
      continue;
    }
    if (seen.has(item.Id)) continue;
    seen.add(item.Id);
    const ids = providerKeys(item);
    const keys =
      year && year >= 1870 && year <= 2200
        ? Array.from(namesOf(item), (name) => [item.Type, year, name].join('|'))
        : [];
    // Localized labels need not overlap. A series requires a TMDB ID,
    // a compatible year and no evidence of a season-specific entry.
    if (
      year &&
      year >= 1870 &&
      year <= 2200 &&
      (item.Type === 'Movie' || !separatePart(item))
    ) {
      for (const [key, value] of ids) {
        if (key === 'tmdb' || (item.Type === 'Movie' && key === 'imdb'))
          keys.push([item.Type, year, key, value].join('|'));
      }
    }
    const matches = new Set<TitleCard>();
    for (const key of keys) {
      for (const card of index.get(key) ?? []) {
        const known = identifiers.get(card)!;
        if (![...ids].some(([k, v]) => known.has(k) && known.get(k) !== v))
          matches.add(card);
      }
    }
    // A title without identifiers must never bridge two distinct works.
    let card: TitleCard;
    if (matches.size === 1) {
      card = matches.values().next().value!;
      for (const [k, v] of ids) identifiers.get(card)!.set(k, v);
      const rank = priority(item) - priority(card.item);
      if (rank > 0 || (rank === 0 && ids.size > providerKeys(card.item).size)) {
        card.alternatives.unshift(card.item);
        card.item = item;
      } else card.alternatives.push(item);
    } else {
      card = { item, alternatives: [] };
      cards.push(card);
      identifiers.set(card, new Map(ids));
    }
    for (const key of keys) {
      const candidates = index.get(key) ?? new Set<TitleCard>();
      candidates.add(card);
      index.set(key, candidates);
    }
  }
  return cards;
}
