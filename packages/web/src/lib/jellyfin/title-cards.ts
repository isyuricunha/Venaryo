import type { BaseItemDto } from './types';

export interface TitleCard {
  item: BaseItemDto;
  alternatives: BaseItemDto[];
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
  for (const [key, value] of Object.entries(item.ProviderIds ?? {})) {
    if (
      !/^(?:Imdb|Tmdb|Tvdb|MyAnimeList|Kitsu|AniList|AniDB|Simkl|Trakt)$/.test(
        key
      )
    )
      continue;
    if (value && (key === 'Imdb' ? /^tt\d+$/ : /^[1-9]\d*$/).test(value))
      ids.set(key, value);
  }
  return ids;
}

function priority(item: BaseItemDto) {
  const state = item.UserData;
  if (state?.PlaybackPositionTicks) return 4;
  if (state?.IsFavorite) return 3;
  if (state?.Played) return 2;
  return providerKeys(item).size ? 1 : 0;
}

/**
 * Project only the visible cards. Every alternate still opens its original
 * item and keeps its own sources, watch state and artwork. Leave API pages,
 * offsets and cached objects untouched.
 */
export function titleCards(
  items: readonly BaseItemDto[],
  group = true
): TitleCard[] {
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
    // The same movie can have completely different localized titles.
    // Show IDs are not sufficient to establish the identity of a cour.
    if (item.Type === 'Movie' && year) {
      for (const [key, value] of ids) {
        if (key === 'Imdb' || key === 'Tmdb')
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
      if (priority(item) > priority(card.item)) {
        card.alternatives.unshift(card.item);
        card.item = item;
      } else card.alternatives.push(item);
    } else {
      card = { item, alternatives: [] };
      cards.push(card);
      identifiers.set(card, ids);
    }
    for (const key of keys) {
      const candidates = index.get(key) ?? new Set<TitleCard>();
      candidates.add(card);
      index.set(key, candidates);
    }
  }
  return cards;
}
