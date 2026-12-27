import React from 'react';
import { t } from '@lingui/core/macro';
import { useQueries, useQuery } from '@tanstack/react-query';
import { useSession } from '@/lib/jellyfin/session';
import { useFeature } from '@/lib/jellyfin/server-info';
import {
  useItemOptions,
  useKey,
  useLibraryHeads,
  useSimilar,
} from '@/lib/jellyfin/queries';
import type { BaseItemDto } from '@/lib/jellyfin/types';
import { MediaRow } from '@/components/media/media-row';
import { PosterCard } from '@/components/media/cards';
import { ItemMenu } from '@/components/media/item-menu';
import { cardImages } from '@/lib/artwork/urls';
import { href, itemPath } from '@/lib/paths';
import { itemSubtitle } from '@/lib/format';
import { useInterests } from './interests';
import { rank, seedTitles, type Suggestions } from './rank';

export function DiscoverRows({ views }: { views: BaseItemDto[] }) {
  return useFeature('discovery') ? <Rows views={views} /> : null;
}

function Rows({ views }: { views: BaseItemDto[] }) {
  const { client } = useSession();
  const [minutes, setMinutes] = React.useState(0);
  const interests = useInterests();
  const query = useQuery({
    queryKey: [...useKey(), 'suggestions'],
    queryFn: () => client.get<Suggestions>('/Venaryo/Notices/Suggestions'),
    staleTime: 300000,
  });
  const suggestions = query.data ?? { history: [], trending: [] };
  const signals = interests.data?.items ?? [];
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
  const recent = suggestions.history.find(
    (r) => r.played && known.some(([item, w]) => w > 0 && item.Id === r.id)
  );
  const source = known.find(([item]) => item.Id === recent?.id)?.[0];
  const related = useSimilar(source?.Id ?? '', !!source?.Id);
  const similar = related.data?.Items ?? [];
  const heads = useLibraryHeads(
    known.length || suggestions.trending.length ? views.slice(0, 4) : [],
    36
  );
  const candidates = [...similar, ...heads.flatMap((h) => h.data?.Items ?? [])];
  const similarIds = new Set(similar.map((i) => i.Id!));
  const all = rank(
    candidates,
    signals,
    suggestions,
    known,
    similarIds,
    minutes,
    new Date().getHours()
  );
  if (!interests.data || (!all.length && !minutes)) return null;
  const because = all.filter((i) => similarIds.has(i.Id!)).slice(0, 10);
  const hot = all.filter(
    (i) => suggestions.trending.includes(i.Id!) && !because.includes(i)
  );
  const picks = all
    .filter((i) => !because.includes(i) && !hot.includes(i))
    .slice(0, 16);
  const row = (id: string, title: string, items: BaseItemDto[]) =>
    items.length ? (
      <MediaRow id={id} title={title} shape="poster" loading={false}>
        {items.map((item) => (
          <ItemMenu key={item.Id} item={item}>
            <PosterCard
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
      <div className="flex flex-wrap items-center gap-2 px-4 lg:ps-0">
        <span className="me-2 text-sm text-gray-300">{t`Time available`}</span>
        {[0, 30, 60, 90, 120].map((m) => (
          <button
            key={m}
            className="rounded-full bg-white/10 px-3 py-2 text-sm hover:bg-white/20 aria-pressed:bg-white aria-pressed:text-black"
            aria-pressed={minutes === m}
            onClick={() => setMinutes(m)}
          >
            {m ? t`${m} min` : t`Any length`}
          </button>
        ))}
      </div>
      {!all.length && (
        <p className="px-4 text-gray-300">{t`No suggestions fit this duration.`}</p>
      )}
      {row('picks', t`Picked for you`, picks)}
      {name && row('because', t`Because you watched ${name}`, because)}
      {row('trending', t`Trending on this server`, hot)}
    </>
  );
}
