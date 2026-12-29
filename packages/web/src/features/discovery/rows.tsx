import { t } from '@lingui/core/macro';
import { isAndroidTvEdition, tvPolicy } from '@/lib/android-tv';
import { useNear } from '@/hooks/use-in-view';
import { useQueries, useQuery } from '@tanstack/react-query';
import { useSession } from '@/lib/jellyfin/session';
import { useFeature } from '@/lib/jellyfin/server-info';
import {
  useItemOptions,
  useKey,
  useLibraryHeads,
  useSimilar,
} from '@/lib/jellyfin/queries';
import type { BaseItemDto, BaseItemDtoQueryResult } from '@/lib/jellyfin/types';
import { MediaRow } from '@/components/media/media-row';
import { PosterCard } from '@/components/media/cards';
import { ItemMenu } from '@/components/media/item-menu';
import { cardImages } from '@/lib/artwork/urls';
import { href, itemPath } from '@/lib/paths';
import { itemSubtitle, lacksDetails } from '@/lib/format';
import { requestedCatalogItems } from '@/lib/jellyfin/catalog-lookup';
import { useInterests } from './interests';
import { rank, seedTitles, trendingIds, type Suggestions } from './rank';

type RowProps = {
  views: BaseItemDto[];
  /** Only the dedicated recommendations view sets a duration or shows empty states. */
  minutes?: number;
  viewsFailed?: boolean;
};

export function DiscoverRows(props: RowProps) {
  const available = useFeature('discovery');
  const lazy = isAndroidTvEdition() && props.minutes === undefined;
  const [ref, near] = useNear<HTMLDivElement>('480px', !lazy);
  if (!available) return null;
  if (!lazy) return <Rows {...props} />;
  return (
    <div ref={ref} className={!near ? 'min-h-24' : undefined}>
      {near && <Rows {...props} />}
    </div>
  );
}

function Rows({ views, minutes, viewsFailed }: RowProps) {
  const { client, user } = useSession();
  const key = useKey();
  const interests = useInterests();
  const canonical = useFeature('canonicalTitles');
  const query = useQuery({
    queryKey: [...key, 'suggestions'],
    queryFn: () => client.get<Suggestions>('/Venaryo/Notices/Suggestions'),
    staleTime: 300000,
  });
  const suggestions = query.data ?? { history: [], trending: [] };
  const signals = interests.data?.items ?? [];
  const ids = trendingIds(signals, suggestions);
  const trending = useQuery({
    queryKey: [...key, 'discovery-trending', ids],
    enabled: !!interests.data && ids.length > 0,
    queryFn: ({ signal }) =>
      client.get<BaseItemDtoQueryResult>(
        '/Items',
        {
          userId: user.Id,
          Ids: ids.join(','),
          Fields: 'Genres,People',
          IncludeItemTypes: 'Movie,Series',
        },
        signal
      ),
    staleTime: 300000,
    retry: false,
  });
  const seeds = seedTitles(signals, suggestions);
  const options = useItemOptions();
  const details = useQueries({
    queries: seeds.map(([id]) => ({
      ...options(id),
      staleTime: 600000,
      retry: false as const,
    })),
  });
  const known = details.flatMap((d, i): [BaseItemDto, number][] =>
    d.data ? [[d.data, seeds[i][1]]] : []
  );
  const lookedUp = requestedCatalogItems(
    [...(trending.data?.Items ?? []), ...known.map(([item]) => item)],
    [...ids, ...seeds.map(([id]) => id)],
    canonical
  );
  const resolveId = (id: string) => lookedUp.get(id)?.Id ?? id;
  const resolvedSuggestions: Suggestions = {
    history: suggestions.history.map((entry) => ({
      ...entry,
      id: resolveId(entry.id),
    })),
    trending: [...new Set(suggestions.trending.map(resolveId))],
  };
  const resolvedIds = [...new Set(ids.map(resolveId))];
  const recent = resolvedSuggestions.history.find(
    (r) => r.played && known.some(([item, w]) => w > 0 && item.Id === r.id)
  );
  const source = known.find(([item]) => item.Id === recent?.id)?.[0];
  const related = useSimilar(source?.Id ?? '', !!source?.Id);
  const similar = related.data?.Items ?? [];
  const policy = tvPolicy();
  const heads = useLibraryHeads(
    known.length ? views.slice(0, policy ? 2 : 4) : [],
    policy ? 20 : 36
  );
  const candidates = [
    ...similar,
    ...ids.flatMap((id) => lookedUp.get(id) ?? []),
    ...heads.flatMap((h) => h.data?.Items ?? []),
  ].filter((i) => !lacksDetails(i));
  const similarIds = new Set(similar.map((i) => i.Id!));
  const all = rank(
    candidates,
    signals.map((entry) => ({ ...entry, item: resolveId(entry.item) })),
    resolvedSuggestions,
    known,
    similarIds,
    minutes ?? 0,
    new Date().getHours()
  );
  if (!interests.data || !all.length) {
    if (minutes === undefined) return null;
    const sources = [interests, query, trending, related, ...details, ...heads];
    const message = sources.some((s) => s.isLoading)
      ? t`Loading…`
      : viewsFailed || sources.some((s) => s.isError)
        ? t`Could not load recommendations.`
        : minutes
          ? t`No suggestions fit this duration.`
          : t`No recommendations yet.`;
    return (
      <p role="status" className="text-[--muted]">
        {message}
      </p>
    );
  }
  const because = all.filter((i) => similarIds.has(i.Id!)).slice(0, 10);
  const hot = resolvedIds
    .map((id) => all.find((i) => i.Id === id && !because.includes(i)))
    .filter((item): item is BaseItemDto => !!item);
  const picks = all
    .filter((i) => !because.includes(i) && !hot.includes(i))
    .slice(0, 16);
  const row = (id: string, title: string | undefined, items: BaseItemDto[]) =>
    items.length ? (
      <MediaRow id={id} title={title} shape="poster" loading={false}>
        {items.map((item) => (
          <ItemMenu key={item.Id} item={item}>
            <PosterCard
              item={item}
              href={href(itemPath(item))}
              shape="poster"
              image={(width) =>
                cardImages(client, item, 'poster', { maxWidth: width })
              }
              title={item.Name ?? ''}
              subtitle={itemSubtitle(item)}
              itemType={item.Type}
            />
          </ItemMenu>
        ))}
      </MediaRow>
    ) : null;
  const name = source?.Name;
  return (
    <>
      {row(
        'picks',
        minutes === undefined ? t`Picked for you` : undefined,
        picks
      )}
      {name && row('because', t`Because you watched ${name}`, because)}
      {row('trending', t`Trending on this server`, hot)}
    </>
  );
}
