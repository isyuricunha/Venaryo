import type { BaseItemDto } from '../../lib/jellyfin/types';

export type Suggestions = {
  history: { id: string; at: number; played: boolean; dropped: boolean }[];
  trending: string[];
};
export type Signal = {
  item: string;
  reaction: 'like' | 'dislike' | 'hide' | null;
  followed: number | null;
};

// Keep metadata hydration bounded; the API returns popularity order, not playable streams.
export function trendingIds(signals: Signal[], suggestions: Suggestions) {
  const excluded = new Set([
    ...signals.map((s) => s.item),
    ...suggestions.history.map((r) => r.id),
  ]);
  return [...new Set(suggestions.trending)]
    .filter((id) => id && !excluded.has(id))
    .slice(0, 12);
}

export function seedTitles(signals: Signal[], { history }: Suggestions) {
  const explicit = new Map(signals.map((s) => [s.item, s]));
  const seeds = new Map<string, number>();
  const hour = new Date().getHours();
  for (const s of signals) {
    if (s.reaction === 'like') seeds.set(s.item, 4);
    else if (s.reaction === 'dislike') seeds.set(s.item, -3);
    else if (s.followed && !s.reaction) seeds.set(s.item, 2);
  }
  for (const r of history) {
    if (r.dropped || explicit.get(r.id)?.reaction || seeds.has(r.id)) continue;
    const diff = Math.abs(new Date(r.at).getHours() - hour);
    seeds.set(r.id, r.at && Math.min(diff, 24 - diff) <= 2 ? 3 : 2);
  }
  const entries = [...seeds].sort((a, b) => b[1] - a[1]);
  return [
    ...entries.filter(([, w]) => w > 0).slice(0, 4),
    ...entries.filter(([, w]) => w < 0).slice(0, 2),
  ];
}

function traits(item: BaseItemDto) {
  return [
    ...(item.Genres ?? []).map((g) => 'genre:' + g),
    ...(item.People ?? [])
      .filter((p) => p.Type === 'Actor' && p.Name)
      .slice(0, 10)
      .map((p) => 'actor:' + p.Name),
  ];
}
export function rank(
  candidates: BaseItemDto[],
  signals: Signal[],
  suggestions: Suggestions,
  seeds: [BaseItemDto, number][],
  similar: Set<string>,
  minutes: number,
  hour: number
) {
  const excluded = new Set([
    ...signals.map((s) => s.item),
    ...suggestions.history.map((r) => r.id),
  ]);
  const trending = new Set(suggestions.trending);
  const weights = new Map<string, number>();
  for (const [item, weight] of seeds)
    for (const key of traits(item))
      weights.set(key, (weights.get(key) ?? 0) + weight);
  const seen = new Set<string>();
  const scored = [];
  for (const item of candidates) {
    const id = item.Id;
    if (
      !id ||
      seen.has(id) ||
      excluded.has(id) ||
      item.UserData?.Played ||
      item.UserData?.PlaybackPositionTicks ||
      item.LocationType === 'Virtual' ||
      (item.Type !== 'Movie' && item.Type !== 'Series')
    )
      continue;
    const runtime = (item.RunTimeTicks ?? 0) / 600000000;
    if (minutes && (!runtime || runtime > minutes)) continue;
    seen.add(id);
    let score = similar.has(id) ? 4 : 0;
    for (const key of traits(item)) score += weights.get(key) ?? 0;
    if (trending.has(id)) score += 2;
    if (score <= 0) continue;
    if (!minutes && runtime && runtime <= 45 && (hour >= 22 || hour < 7))
      score++;
    scored.push({ item, score });
  }
  return scored.sort((a, b) => b.score - a.score).map((r) => r.item);
}
