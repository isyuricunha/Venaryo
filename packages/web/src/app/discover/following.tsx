import React from 'react';
import { t } from '@lingui/core/macro';
import { BiBell, BiBellOff } from 'react-icons/bi';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@aiostreams/ui/button';
import { Skeleton } from '@aiostreams/ui/skeleton';
import { PageBody, PageHeader } from '@/components/shell/page';
import { CardGrid } from '@/components/media/media-row';
import { PosterCard } from '@/components/media/cards';
import {
  useInterests,
  useTitleInterests,
} from '@/features/discovery/interests';
import { cardImages } from '@/lib/artwork/urls';
import { itemSubtitle, lacksDetails, shortDate } from '@/lib/format';
import { useSession } from '@/lib/jellyfin/session';
import { requestedCatalogItems } from '@/lib/jellyfin/catalog-lookup';
import { useKey } from '@/lib/jellyfin/queries';
import { useFeature } from '@/lib/jellyfin/server-info';
import { usePageShown } from '@/lib/page-shown';
import type { BaseItemDto, BaseItemDtoQueryResult } from '@/lib/jellyfin/types';
import { href, navigate, to } from '@/lib/paths';

const PAGE_SIZE = 24;

export function FollowingLink({ centered = false }: { centered?: boolean }) {
  return useFeature('discovery') ? (
    <Button
      data-ui="following-link"
      size="sm"
      intent="gray-subtle"
      className={centered ? 'mx-auto mt-4 flex rounded-full' : 'rounded-full'}
      onClick={() => navigate(to.following)}
    >
      {t`Following`}
    </Button>
  ) : null;
}

function FollowedCard({
  id,
  followed,
  item,
  onRemove,
}: {
  id: string;
  followed: number;
  item?: BaseItemDto;
  onRemove: (id: string) => void;
}) {
  const { client } = useSession();
  const controller = useTitleInterests(id, true);
  const ready = item?.Type === 'Series' && !!item.Name && !lacksDetails(item);
  const name = ready ? item.Name! : t`Title unavailable`;
  return (
    <div
      data-ui="followed-card"
      data-followed-id={id}
      className="min-w-0 space-y-2"
    >
      <PosterCard
        href={href(to.item(ready ? (item.Id ?? id) : id))}
        shape="poster"
        image={(width) =>
          ready ? cardImages(client, item, 'poster', { maxWidth: width }) : []
        }
        title={name}
        subtitle={
          ready
            ? itemSubtitle(item)
            : shortDate(new Date(followed).toISOString())
        }
        // eslint-disable-next-line lingui/no-unlocalized-strings -- Jellyfin item type
        itemType="Series"
        unwatched={
          ready ? (item.UserData?.UnplayedItemCount ?? undefined) : undefined
        }
      />
      <Button
        data-ui="unfollow-series"
        type="button"
        intent="gray-subtle"
        size="sm"
        className="w-full rounded-lg"
        leftIcon={<BiBellOff aria-hidden />}
        aria-label={t`Unfollow series: ${name}`}
        aria-disabled={
          controller.pending ||
          !controller.online ||
          controller.interests.isError ||
          undefined
        }
        disabled={!controller.online}
        onClick={() => {
          if (controller.pending || controller.interests.isError) return;
          onRemove(id);
          controller.mutate({ action: 'follow', item: id, value: false });
        }}
      >
        {t`Unfollow series`}
      </Button>
    </div>
  );
}

/** The interest list is authoritative. Metadata may lag or temporarily fail,
 * but a follow must never disappear from this page because a catalog did. */
export function FollowingPage() {
  const { client, user } = useSession();
  const key = useKey();
  const supported = useFeature('discovery');
  const canonical = useFeature('canonicalTitles');
  const shown = usePageShown();
  const interests = useInterests(supported);
  const follows = React.useMemo(
    () =>
      (interests.data?.items ?? []).flatMap((item) => {
        if (item.followed === null) return [];
        const timestamp = Number(item.followed);
        return Number.isFinite(timestamp) &&
          timestamp >= 0 &&
          timestamp <= 8.64e15
          ? [{ ...item, followed: timestamp }]
          : [];
      }),
    [interests.data]
  );
  const [requestedPage, setPage] = React.useState(0);
  const pageCount = Math.max(1, Math.ceil(follows.length / PAGE_SIZE));
  const page = Math.min(requestedPage, pageCount - 1);
  const active = follows.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
  const ids = active.map((item) => item.item);
  const titles = useQuery({
    queryKey: [...key, 'following-details', ids],
    enabled: supported && ids.length > 0,
    queryFn: ({ signal }) =>
      client.get<BaseItemDtoQueryResult>(
        '/Items',
        {
          userId: user.Id,
          Ids: ids.join(','),
          IncludeItemTypes: 'Series',
        },
        signal
      ),
    staleTime: 60000,
    retry: false,
  });
  const byId = requestedCatalogItems(titles.data?.Items ?? [], ids, canonical);
  const missing = ids.some((id) => {
    const item = byId.get(id);
    return !item || item.Type !== 'Series' || !item.Name || lacksDetails(item);
  });
  const grid = React.useRef<HTMLDivElement>(null);
  const fallback = React.useRef<HTMLDivElement>(null);
  const lastRemoval = React.useRef<string | null>(null);
  const currentIds = ids.join(',');
  React.useEffect(() => {
    const gone = lastRemoval.current;
    if (
      !gone ||
      !shown ||
      titles.isLoading ||
      follows.some((item) => item.item === gone)
    )
      return;
    lastRemoval.current = null;
    // Restore focus after removing a card; never steal focus if the viewer
    // already navigated to another control while the mutation was pending.
    if (document.activeElement !== document.body) return;
    const target =
      grid.current?.querySelector<HTMLElement>('a[href]') ??
      fallback.current?.querySelector<HTMLElement>('button');
    target?.focus();
  }, [currentIds, follows, shown, titles.isLoading]);
  React.useEffect(() => {
    if (requestedPage !== page) setPage(page);
  }, [requestedPage, page]);

  return (
    <PageBody>
      <PageHeader
        title={t`Following`}
        actions={
          <>
            <Button
              size="sm"
              intent="gray-subtle"
              className="rounded-full"
              onClick={() => navigate(to.discover())}
            >{t`Catalog`}</Button>
            {supported && (
              <>
                <Button
                  size="sm"
                  intent="gray-subtle"
                  className="rounded-full"
                  onClick={() => navigate(to.recommendations)}
                >{t`Picked for you`}</Button>
                <Button
                  size="sm"
                  intent="gray-subtle"
                  className="rounded-full"
                  onClick={() => navigate(to.calendar())}
                >{t`Calendar`}</Button>
                <Button
                  size="sm"
                  intent="gray-subtle"
                  className="rounded-full"
                  leftIcon={<BiBell aria-hidden />}
                  onClick={() => navigate(to.notices)}
                >{t`Episode alerts`}</Button>
              </>
            )}
          </>
        }
      />
      {!supported ? (
        <p className="text-[--muted]">{t`Not available`}</p>
      ) : interests.isLoading ? (
        <p role="status" className="text-[--muted]">{t`Loading…`}</p>
      ) : interests.isError ? (
        <div ref={fallback} role="alert" className="space-y-3">
          <p className="text-[--muted]">{t`Could not load your preferences.`}</p>
          <Button
            size="sm"
            intent="gray-subtle"
            disabled={interests.isFetching}
            onClick={() => void interests.refetch()}
          >{t`Try again`}</Button>
        </div>
      ) : !follows.length ? (
        <div
          ref={fallback}
          data-ui="following-empty"
          className="mx-auto flex max-w-md flex-col items-center gap-4 rounded-2xl border border-white/10 bg-white/[0.03] p-8 text-center"
        >
          <BiBell aria-hidden className="size-10 text-brand-400" />
          <p className="text-lg font-medium">{t`Follow a series or anime to see it here.`}</p>
          <p className="text-sm text-[--muted]">{t`Open a title and choose Follow series in More.`}</p>
          <Button
            intent="gray-subtle"
            onClick={() => navigate(to.discover())}
          >{t`Catalog`}</Button>
        </div>
      ) : (
        <>
          {(titles.isError || (titles.isSuccess && missing)) && (
            <div role="status" className="flex flex-wrap items-center gap-3">
              <p className="text-sm text-[--muted]">{t`Some followed titles could not be loaded.`}</p>
              <Button
                size="sm"
                intent="gray-subtle"
                disabled={titles.isFetching}
                onClick={() => void titles.refetch()}
              >{t`Try again`}</Button>
            </div>
          )}
          <div ref={grid} data-ui="following-grid" data-nav-start>
            <CardGrid shape="poster">
              {active.map((entry) =>
                titles.isLoading ? (
                  <Skeleton
                    key={entry.item}
                    className="aspect-[2/3] h-auto w-full rounded-lg"
                  />
                ) : (
                  <FollowedCard
                    key={entry.item}
                    id={entry.item}
                    followed={entry.followed}
                    item={byId.get(entry.item)}
                    onRemove={(id) => {
                      lastRemoval.current = id;
                    }}
                  />
                )
              )}
            </CardGrid>
          </div>
          {pageCount > 1 && (
            <div className="flex flex-wrap items-center justify-center gap-3">
              <Button
                size="sm"
                intent="gray-subtle"
                disabled={page === 0}
                onClick={() => setPage(page - 1)}
              >{t`Previous`}</Button>
              <span aria-live="polite" className="text-sm text-[--muted]">
                {page + 1} / {pageCount}
              </span>
              <Button
                size="sm"
                intent="gray-subtle"
                disabled={page + 1 >= pageCount}
                onClick={() => setPage(page + 1)}
              >{t`Next`}</Button>
            </div>
          )}
        </>
      )}
    </PageBody>
  );
}
