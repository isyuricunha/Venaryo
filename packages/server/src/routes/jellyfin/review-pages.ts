import type {
  ReviewQuery,
  ReviewSource,
  parseReviews,
} from './review-model.js';

export type Page = ReturnType<typeof parseReviews>;
export type PageEntry = { page: Page } | { unavailableUntil: number };

interface Store {
  get(key: string): Promise<PageEntry | undefined>;
  set(key: string, value: PageEntry, ttl: number): Promise<unknown>;
}

export class ReviewsUnavailable extends Error {
  constructor(
    readonly retryAfter: number,
    readonly providerLimited = false
  ) {
    super('Reviews temporarily unavailable');
  }
}

// Include overhead and both possible string encodings. The cache is shared
// read-only and weighed by content, not just by number of titles.
export function pageWeight(entry: PageEntry): number {
  return (
    1024 +
    ('page' in entry
      ? entry.page.items.reduce(
          (size, item) =>
            size +
            384 +
            2 * (item.text.length + item.author.length + item.id.length),
          0
        )
      : 0)
  );
}

/** Coalesce public pages within the same provider credential scope, not viewer
 * IDs. A transient failure is not a permanent "no reviews" result. */
export function reviewPageLoader(store: Store, now = Date.now) {
  const pending = new Map<string, Promise<Page>>();
  // A shared provider may return several 429s concurrently. Keep the longest
  // deadline atomically; a later short response cannot erase the first one.
  const cooldowns = new Map<string, number>();
  const active: Record<ReviewSource, number> = {
    tmdb: 0,
    anilist: 0,
    trakt: 0,
  };

  function check(entry: PageEntry | undefined) {
    if (entry && 'unavailableUntil' in entry && entry.unavailableUntil > now())
      throw new ReviewsUnavailable(
        Math.ceil((entry.unavailableUntil - now()) / 1000)
      );
  }
  return async (
    q: ReviewQuery,
    scope: string,
    fetchPage: () => Promise<Page>
  ) => {
    const provider = q.source + ':' + scope;
    const key = [
      provider,
      q.source === 'anilist' ? 'anime' : q.kind,
      q.id,
      q.page,
    ].join(':');
    const cached = await store.get(key);
    if (cached && 'page' in cached) return cached.page;
    check(cached);
    const existing = pending.get(key);
    if (existing) return existing;
    const until = cooldowns.get(provider);
    if (until !== undefined) {
      if (until > now())
        throw new ReviewsUnavailable(Math.ceil((until - now()) / 1000));
      cooldowns.delete(provider);
    }
    if (pending.size >= 12 || active[q.source] >= 6)
      throw new ReviewsUnavailable(2);
    active[q.source]++;
    const task = Promise.resolve()
      .then(async () => {
        try {
          const page = await fetchPage();
          await store.set(
            key,
            { page },
            page.items.length || page.more ? 1800 : 180
          );
          return page;
        } catch (cause) {
          const error =
            cause instanceof ReviewsUnavailable
              ? cause
              : new ReviewsUnavailable(5);
          const until = now() + error.retryAfter * 1000;
          if (error.providerLimited) {
            const deadline = Math.max(until, cooldowns.get(provider) ?? 0);
            cooldowns.delete(provider);
            if (cooldowns.size >= 256)
              cooldowns.delete(cooldowns.keys().next().value!);
            cooldowns.set(provider, deadline);
            throw new ReviewsUnavailable(
              Math.ceil((deadline - now()) / 1000),
              true
            );
          }
          await store.set(key, { unavailableUntil: until }, error.retryAfter);
          throw error;
        }
      })
      .finally(() => {
        pending.delete(key);
        active[q.source]--;
      });
    pending.set(key, task);
    return task;
  };
}
