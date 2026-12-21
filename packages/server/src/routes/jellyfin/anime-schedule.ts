type ScheduleMeta = {
  type: string;
  id: string;
  genres?: string[] | null;
  videos?: readonly { season?: number | null }[] | null;
};

export function animeSchedule(type: string, meta: ScheduleMeta) {
  const anime =
    type === 'anime' ||
    meta.type === 'anime' ||
    /^(?:kitsu|anilist|mal|anidb|myanimelist)[:-]/i.test(meta.id) ||
    !!meta.genres?.some((genre) => genre.trim().toLowerCase() === 'anime');
  // Keep the original episode IDs for providers that use S0 exclusively.
  // An ordinary show with a real season still has a separate specials group.
  return {
    anime,
    zeroOnly:
      anime &&
      !!meta.videos?.length &&
      meta.videos.every((v) => v.season === 0),
  };
}

export function nearestPremiere<T>(
  slots: readonly T[],
  date: (slot: T) => string | null | undefined,
  now: number
): T | undefined {
  let first: T | undefined;
  let earliest = Infinity;
  for (const slot of slots) {
    const at = Date.parse(date(slot) ?? '');
    if (at > now && at < earliest) {
      earliest = at;
      first = slot;
    }
  }
  return first;
}
