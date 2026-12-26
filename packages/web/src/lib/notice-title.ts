import type { NoticeTitleIds, ViewerNotice } from '@/features/notices/queries';
import type { BaseItemDto } from './jellyfin/types';

type Provider = Exclude<keyof NoticeTitleIds, 'kind'>;
const providers = new Map<string, Provider>([
  ['imdb', 'imdb'],
  ['tmdb', 'tmdb'],
  ['tvdb', 'tvdb'],
  ['kitsu', 'kitsu'],
  ['anilist', 'anilist'],
  ['myanimelist', 'mal'],
  ['mal', 'mal'],
  ['anidb', 'anidb'],
  ['simkl', 'simkl'],
  ['trakt', 'trakt'],
]);

/** Use only the provider IDs of the resolved title on the current route.
 * Episode and season IDs can name a different work in the same provider. */
export function noticeTitleIds(
  requestedId: string,
  item: Pick<BaseItemDto, 'Id' | 'Type' | 'ProviderIds'>
): NoticeTitleIds | null {
  if (!requestedId || item.Id !== requestedId) return null;
  const kind =
    item.Type === 'Movie' ? 'movie' : item.Type === 'Series' ? 'series' : null;
  if (!kind) return null;

  const known = new Map<Provider, string>();
  const conflicting = new Set<Provider>();
  for (const [key, raw] of Object.entries(item.ProviderIds ?? {})) {
    const provider = providers.get(key.toLowerCase());
    if (!provider || typeof raw !== 'string' || conflicting.has(provider))
      continue;
    const id = raw.trim();
    if (
      !(provider === 'imdb' ? /^tt[0-9]{7,12}$/ : /^[1-9][0-9]{0,17}$/).test(id)
    )
      continue;
    if (known.has(provider) && known.get(provider) !== id) {
      // Don't guess which alias is correct when the catalog disagrees with itself.
      known.delete(provider);
      conflicting.add(provider);
    } else {
      known.set(provider, id);
    }
  }
  return known.size ? { kind, ...Object.fromEntries(known) } : null;
}

/** A result is never valid on another title just because names, a numeric ID
 * in another provider, or a list's previous page happen to match. */
export function noticesForTitle<
  T extends Pick<ViewerNotice, 'id' | 'target' | 'revision'>,
>(ids: NoticeTitleIds, pages: readonly { items: readonly T[] }[]): T[] {
  const unique = new Map<string, T>();
  for (const page of pages) {
    for (const notice of page.items) {
      const target = notice.target;
      if (
        target?.kind === ids.kind &&
        providers.get(target.provider) === target.provider &&
        ids[target.provider] === target.id &&
        (unique.get(notice.id)?.revision ?? -1) < notice.revision
      ) {
        unique.set(notice.id, notice);
      }
    }
  }
  return [...unique.values()];
}
