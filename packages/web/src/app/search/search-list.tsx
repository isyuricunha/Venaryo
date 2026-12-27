import React from 'react';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { LuChevronRight, LuHeart, LuX } from 'react-icons/lu';
import { toast } from 'sonner';
import { cn } from '@aiostreams/ui/core/styling';
import { Anchor } from '@/components/anchor';
import { Artwork, ProgressBar } from '@/components/media/cards';
import { ItemMenu } from '@/components/media/item-menu';
import { cardImages } from '@/lib/artwork/urls';
import { useArtBackground } from '@/lib/artwork/background';
import { itemSubtitle, progressOf } from '@/lib/format';
import { useItem } from '@/lib/jellyfin/queries';
import { useSession } from '@/lib/jellyfin/session';
import type { TitleCard } from '@/lib/jellyfin/title-cards';
import type { BaseItemDto } from '@/lib/jellyfin/types';
import { offersFavourite, useSetFavorite } from '@/lib/jellyfin/watch-state';
import { href, itemPath } from '@/lib/paths';

export function titleInfo(item: BaseItemDto) {
  const type =
    item.Type === 'Series' ? t`TV show` : item.Type === 'Movie' ? t`Movie` : '';
  return [itemSubtitle(item), type].filter(Boolean).join(' · ');
}

export function SearchList({
  cards,
  current,
  onPick,
  onClose,
}: {
  cards: TitleCard[];
  current: TitleCard;
  onPick(item: BaseItemDto): void;
  onClose(): void;
}) {
  const { client } = useSession();
  const preview = React.useRef<HTMLElement>(null);
  return (
    <div
      data-ui="search-list"
      className="flex flex-col-reverse gap-4 sm:grid sm:grid-cols-[1fr_1.12fr] lg:gap-6"
    >
      <div data-nav-group className="min-w-0 space-y-1">
        {cards.map((card) => {
          const { item, alternatives } = card;
          const progress = progressOf(item);
          return (
            <ItemMenu key={item.Id} item={item} alternatives={alternatives}>
              <button
                type="button"
                data-ui="search-list-item"
                aria-pressed={card === current}
                onClick={() => {
                  onPick(item);
                  if (
                    preview.current &&
                    preview.current.getBoundingClientRect().top < 0
                  ) {
                    preview.current.scrollIntoView({ block: 'center' });
                  }
                }}
                className="flex w-full items-center gap-3.5 rounded-xl p-2 pe-4 text-start transition-colors hover:bg-white/5"
              >
                <span className="relative aspect-[2/3] w-12 flex-none overflow-hidden rounded-md bg-gray-900">
                  <Artwork
                    src={(w) =>
                      cardImages(client, item, 'poster', { maxWidth: w })
                    }
                    alt=""
                  />
                  {progress != null && <ProgressBar percent={progress} />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="line-clamp-2 break-words font-semibold">
                    {item.Name}
                  </span>
                  <span className="mt-1 block text-sm text-white/65">
                    {titleInfo(item)}
                  </span>
                </span>
                <LuChevronRight
                  aria-hidden
                  className="flex-none text-lg opacity-75 rtl:rotate-180"
                />
              </button>
            </ItemMenu>
          );
        })}
      </div>
      <section
        ref={preview}
        aria-label={t`Preview`}
        data-ui="search-preview"
        className="relative isolate flex min-w-0 items-center justify-center overflow-hidden rounded-2xl bg-gray-900 p-3 ring-1 ring-inset ring-white/10 sm:p-6"
      >
        <button
          type="button"
          data-ui="search-preview-close"
          aria-label={t`Close`}
          onClick={onClose}
          className="absolute end-1 top-1 z-10 grid size-11 place-items-center rounded-full text-xl text-white/80 transition-colors hover:bg-black/40 hover:text-white sm:end-3 sm:top-3 sm:size-9 sm:bg-black/25"
        >
          <LuX />
        </button>
        <TitlePreview key={current.item.Id} item={current.item} />
      </section>
    </div>
  );
}

function TitlePreview({ item }: { item: BaseItemDto }) {
  const { client } = useSession();
  const { data } = useItem(item.Overview ? '' : (item.Id ?? ''));
  const details = { ...item, ...data };
  useArtBackground(details);
  const favorite = !!(item.UserData?.IsFavorite ?? data?.UserData?.IsFavorite);
  const setFavorite = useSetFavorite();
  const action = favorite ? t`Remove favourite` : t`Add favourite`;
  const url = href(itemPath(item));
  const image = (width: number) =>
    cardImages(client, details, 'poster', { maxWidth: width });
  return (
    <>
      <div
        aria-hidden
        className="pointer-events-none absolute -inset-12 -z-10 opacity-45 blur-3xl"
      >
        <Artwork src={() => image(160)} alt="" />
      </div>
      <div className="absolute inset-0 -z-10 bg-gradient-to-b from-transparent to-gray-950/90" />
      <div className="search-tile flex w-full items-center gap-4 sm:flex-col sm:text-center">
        <div className="relative aspect-[2/3] w-[27%] flex-none overflow-hidden rounded-xl bg-gray-900 shadow-xl sm:w-[min(13rem,17vw)]">
          <Artwork src={image} alt={item.Name ?? ''} />
        </div>
        <div className="min-w-0">
          <div aria-live="polite" className="pe-8 sm:pe-0">
            <h2 className="line-clamp-3 break-words text-base font-bold leading-tight tracking-tight [text-wrap:balance] sm:text-xl lg:text-2xl">
              {item.Name}
            </h2>
            <p className="mt-1 text-sm text-white/75">{titleInfo(item)}</p>
          </div>
          {details.Overview && (
            <p className="mx-auto mt-3 hidden max-w-[46ch] break-words text-sm leading-relaxed text-white/80 sm:line-clamp-3">
              {details.Overview}
            </p>
          )}
          <div className="mt-3 flex flex-wrap items-center gap-2 sm:mt-5 sm:justify-center">
            <Anchor
              data-ui="search-details"
              href={url}
              className="inline-flex min-h-11 items-center justify-center gap-1 rounded-full bg-white px-4 text-sm font-semibold text-black transition-colors hover:bg-white/85"
            >
              <Trans>Details</Trans>
              <LuChevronRight aria-hidden className="rtl:rotate-180" />
            </Anchor>
            {offersFavourite(item.Type, favorite) && (
              <button
                type="button"
                data-ui="search-favourite"
                aria-pressed={favorite}
                aria-label={action}
                title={action}
                aria-disabled={setFavorite.isPending}
                aria-busy={setFavorite.isPending}
                onClick={() => {
                  if (setFavorite.isPending) return;
                  setFavorite.mutate(
                    { itemId: item.Id!, favorite: !favorite },
                    {
                      onError: () =>
                        toast.error(t`Could not update favourites. Try again.`),
                    }
                  );
                }}
                className={cn(
                  'inline-flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-full bg-white/10 text-sm font-medium transition-colors hover:bg-white/20 aria-disabled:opacity-60 md:px-4',
                  favorite && 'text-brand-400'
                )}
              >
                <LuHeart
                  aria-hidden
                  className={cn('text-lg', favorite && 'fill-current')}
                />
                <span className="hidden md:inline">
                  {favorite ? t`In Favourites` : action}
                </span>
              </button>
            )}
          </div>
        </div>
      </div>
    </>
  );
}
