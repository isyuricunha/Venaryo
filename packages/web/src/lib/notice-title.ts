import type { NoticeTitleIds, ViewerNotice } from '@/features/notices/queries';
import type { BaseItemDto } from './jellyfin/types';

type Provider = Exclude<keyof NoticeTitleIds, 'kind'>;
const providers = new Set<string>([
  'imdb',
  'tmdb',
  'tvdb',
  'kitsu',
  'anilist',
  'mal',
  'anidb',
  'simkl',
  'trakt',
]);

type TitleItem = Pick<BaseItemDto, 'Id' | 'Type' | 'ProviderIds'> & {
  VenaryoNoticeTarget?: unknown;
};

/** Only the dedicated, descriptor-derived target is trusted. Addon metadata
 * may advertise external IDs for a different work. Never infer a target from
 * ProviderIds, a label, an episode/season, or placeholder catalog data. */
export function noticeTitleIds(
  requestedId: string,
  item: TitleItem
): NoticeTitleIds | null {
  if (!requestedId || item.Id !== requestedId) return null;
  const kind =
    item.Type === 'Movie' ? 'movie' : item.Type === 'Series' ? 'series' : null;
  const target = item.VenaryoNoticeTarget as
    Record<string, unknown> | undefined;
  if (!kind || !target || typeof target !== 'object' || target.kind !== kind)
    return null;

  const { provider, id } = target;
  if (
    typeof provider !== 'string' ||
    !providers.has(provider) ||
    typeof id !== 'string' ||
    !(provider === 'imdb' ? /^tt[0-9]{7,12}$/ : /^[1-9][0-9]{0,17}$/).test(id)
  )
    return null;

  return { kind, [provider as Provider]: id };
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
        providers.has(target.provider) &&
        ids[target.provider] === target.id &&
        (unique.get(notice.id)?.revision ?? -1) < notice.revision
      ) {
        unique.set(notice.id, notice);
      }
    }
  }
  return [...unique.values()];
}
