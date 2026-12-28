import React from 'react';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import {
  BiCast,
  BiCheck,
  BiBookmarkMinus,
  BiGroup,
  BiHeart,
  BiListPlus,
  BiShuffle,
  BiShareAlt,
  BiSolidBookmarkMinus,
  BiSolidHeart,
} from 'react-icons/bi';
import { IconButton } from '@aiostreams/ui/button';
import { Tooltip } from '@aiostreams/ui/tooltip';
import { useFeature, useServerInfo } from '@/lib/jellyfin/server-info';
import { useSession } from '@/lib/jellyfin/session';
import {
  publicTitleUrl,
  catalogTitleId,
  catalogTitleUrl,
} from '@/lib/public-title';
import { copyToClipboard } from '@aiostreams/ui/utils/clipboard';
import { toast } from 'sonner';
import {
  useSetDropped,
  offersFavourite,
  useSetFavorite,
  useSetPlayed,
} from '@/lib/jellyfin/watch-state';
import { useRemoteDevices } from '@/lib/jellyfin/history';
import { fullTitle } from '@/lib/format';
import { RatingButton } from './rating';
import { useVersionPicker } from '@/features/versions/version-picker';
import { openAddToPlaylist } from '@/features/playlists/playlists';
import { playable } from '@/lib/playlists';
import { downloadsHost, useMayDownload } from '@/lib/downloads';
import type { BaseItemDto } from '@/lib/jellyfin/types';
import { TrailerButton } from './trailers';
import { trailersOf } from '@/lib/playback/trailers';
import { openPartySheet } from '@/features/party/sheet-state';
import { openRemote } from '@/features/remote/remote-sheet';
import { openRandom } from '@/components/media/random-pick';
import { useParty } from '@/lib/party/party';
import {
  DownloadButton,
  ShowDownloadMenu,
} from '@/features/downloads/download-button';

export const QuickShown = React.createContext<string[] | null>(null);

/** What the phone row fills its three places from, in this order. */
const QUICK = [
  'trailer',
  'watched',
  'favourite',
  'share',
  'download',
  'rating',
  'add-to-playlist',
  'random',
  'party',
  'play-on',
  'drop',
] as const;

function useOffered(item: BaseItemDto, target?: BaseItemDto) {
  const devices = useRemoteDevices();
  const canDrop = useFeature('dropped');
  const mayDownload = useMayDownload();
  const type = item.Type;
  const info = useServerInfo();
  return {
    trailer: !!trailersOf(item).length,
    watched: type !== 'BoxSet',
    favourite: offersFavourite(type, !!item.UserData?.IsFavorite),
    share:
      !!info.features.publicTitlePages &&
      !!(publicTitleUrl(info.publicTitleOrigin, item) || catalogTitleId(item)),
    download:
      mayDownload &&
      ((type === 'Movie' && item.LocationType !== 'Virtual') ||
        type === 'Series'),
    rating: type === 'Movie' || type === 'Series',
    'add-to-playlist': type === 'Movie' && playable(item),
    random: type === 'Series',
    party: type !== 'BoxSet',
    'play-on': !!target && !!devices.data?.length,
    drop: canDrop && type === 'Series',
  } satisfies Record<(typeof QUICK)[number], boolean>;
}

export function useQuickActions(
  item: BaseItemDto,
  target?: BaseItemDto
): string[] {
  const offered = useOffered(item, target);
  return QUICK.filter((name) => offered[name]).slice(0, 3);
}

export function Captioned({
  ui,
  name,
  label,
  order,
  children,
}: {
  ui?: string;
  name: string;
  label: string;
  order?: number;
  children: React.ReactNode;
}) {
  const shown = React.useContext(QuickShown);
  if (!ui) return children;
  const at = shown?.indexOf(name) ?? -1;
  return (
    <div
      data-ui={ui}
      data-name={name}
      data-shown={at >= 0 || undefined}
      style={{ order: at >= 0 ? at : order }}
      className="flex min-w-0 flex-col items-center gap-1.5 text-center text-xs text-gray-300"
    >
      {children}
      <span
        className={
          ui === 'item-more-action'
            ? 'max-w-full [overflow-wrap:anywhere]'
            : 'w-full truncate'
        }
      >
        {label}
      </span>
    </div>
  );
}

/** Visible sheet labels don't need a popup that consumes the remote's first Back. */
function ActionTip({
  caption,
  trigger,
  children,
}: {
  caption?: string;
  trigger: React.ReactElement;
  children: React.ReactNode;
}) {
  return caption === 'item-more-action' ? (
    trigger
  ) : (
    <Tooltip trigger={trigger}>{children}</Tooltip>
  );
}

export function SecondaryActions({
  item,
  season,
  target,
  resumeMs,
  caption,
  onLeave,
}: {
  item: BaseItemDto;
  season?: BaseItemDto;
  target?: BaseItemDto;
  resumeMs: number;
  caption?: string;
  onLeave?: () => void;
}) {
  const picker = useVersionPicker();
  const inParty = !!useParty();
  const offered = useOffered(item, target);
  const { client } = useSession();
  const origin = useServerInfo().publicTitleOrigin;
  const canonical = publicTitleUrl(origin, item);
  const catalogId = catalogTitleId(item);
  return (
    <>
      {offered.share && (canonical || catalogId) && (
        <Captioned ui={caption} name="share" label={t`Share`}>
          <ActionTip
            caption={caption}
            trigger={
              <IconButton
                data-ui="item-action"
                data-name="share"
                intent="gray-subtle"
                className="rounded-full"
                icon={<BiShareAlt />}
                aria-label={t`Share title`}
                onClick={async () => {
                  let shareUrl = canonical;
                  if (!shareUrl && catalogId) {
                    try {
                      const result = await client.post<{ token: string }>(
                        '/Items/' + catalogId + '/PublicTitle'
                      );
                      shareUrl = catalogTitleUrl(origin, result.token);
                    } catch {
                      // Never substitute an authenticated URL for a public page.
                    }
                  }
                  if (!shareUrl) {
                    toast.error(t`Could not copy link`);
                    return;
                  }
                  if (typeof navigator.share === 'function') {
                    try {
                      await navigator.share({
                        title: item.Name ?? '',
                        url: shareUrl,
                      });
                      return;
                    } catch (error) {
                      if (
                        error instanceof DOMException &&
                        error.name === 'AbortError'
                      )
                        return;
                    }
                  }
                  await copyToClipboard(shareUrl, {
                    onSuccess: () => toast.success(t`Link copied`),
                    onError: () => toast.error(t`Could not copy link`),
                  });
                }}
              />
            }
          >
            <Trans>Share title</Trans>
          </ActionTip>
        </Captioned>
      )}
      {offered.trailer && (
        <Captioned ui={caption} name="trailer" label={t`Trailer`}>
          <TrailerButton item={item} compact={!!caption} onPlay={onLeave} />
        </Captioned>
      )}
      {offered.random && (
        <Captioned ui={caption} name="random" label={t`Random`}>
          <ActionTip
            caption={caption}
            trigger={
              <IconButton
                data-ui="item-action"
                data-name="random"
                intent="gray-subtle"
                className="rounded-full"
                icon={<BiShuffle />}
                aria-label={t`Random episode`}
                onClick={() => openRandom({ kind: 'episode', series: item })}
              />
            }
          >
            <Trans>Random episode</Trans>
          </ActionTip>
        </Captioned>
      )}
      {offered.party && (
        <Captioned
          ui={caption}
          name="party"
          label={inParty ? t`Watch party` : t`Watch together`}
        >
          <ActionTip
            caption={caption}
            trigger={
              <IconButton
                data-ui="item-action"
                data-name="party"
                intent="gray-subtle"
                className="rounded-full"
                icon={<BiGroup />}
                aria-label={inParty ? t`Watch party` : t`Watch together`}
                onClick={() =>
                  openPartySheet(
                    target && !inParty
                      ? {
                          play: {
                            title: fullTitle(target),
                            run: () =>
                              picker.play(target, { startMs: resumeMs }),
                          },
                        }
                      : {}
                  )
                }
              />
            }
          >
            {inParty ? t`Watch party` : t`Watch together`}
          </ActionTip>
        </Captioned>
      )}
      {target && offered['play-on'] && (
        <Captioned ui={caption} name="play-on" label={t`Play on`}>
          <ActionTip
            caption={caption}
            trigger={
              <IconButton
                data-ui="item-action"
                data-name="play-on"
                intent="gray-subtle"
                className="rounded-full"
                icon={<BiCast />}
                aria-label={t`Play on another device`}
                onClick={() =>
                  openRemote({ play: { item: target, startMs: resumeMs } })
                }
              />
            }
          >
            <Trans>Play on another device</Trans>
          </ActionTip>
        </Captioned>
      )}
      {offered['add-to-playlist'] && (
        <Captioned ui={caption} name="add-to-playlist" label={t`Playlist`}>
          <ActionTip
            caption={caption}
            trigger={
              <IconButton
                data-ui="item-action"
                data-name="add-to-playlist"
                intent="gray-subtle"
                className="rounded-full"
                icon={<BiListPlus />}
                aria-label={t`Add to playlist`}
                onClick={() => openAddToPlaylist([item])}
              />
            }
          >
            <Trans>Add to playlist</Trans>
          </ActionTip>
        </Captioned>
      )}
      <ItemToggles
        itemId={item.Id!}
        type={item.Type}
        played={!!item.UserData?.Played}
        favorite={!!item.UserData?.IsFavorite}
        dropped={item.UserData?.Likes === false}
        caption={caption}
      />
      {offered.rating && (
        <Captioned ui={caption} name="rating" label={t`Rate`}>
          <RatingButton item={item} />
        </Captioned>
      )}
      {offered.download && item.Type === 'Movie' && (
        <Captioned ui={caption} name="download" label={t`Download`}>
          <DownloadButton item={item} className="size-10 text-lg" />
        </Captioned>
      )}
      {offered.download && item.Type === 'Series' && (
        <Captioned ui={caption} name="download" label={t`Download`}>
          <ShowDownloadMenu series={item} season={season} />
        </Captioned>
      )}
    </>
  );
}

// Apart from the header, which redraws as the next episode and the season arrive.
const ItemToggles = React.memo(function ItemToggles({
  itemId,
  type,
  played,
  favorite,
  dropped,
  caption,
}: {
  itemId: string;
  type: BaseItemDto['Type'];
  played: boolean;
  favorite: boolean;
  dropped: boolean;
  caption?: string;
}) {
  const setPlayed = useSetPlayed();
  const setFavorite = useSetFavorite();
  const setDropped = useSetDropped();
  const canDrop = useFeature('dropped');
  return (
    <>
      {type !== 'BoxSet' && (
        <Captioned
          ui={caption}
          name="watched"
          label={
            caption === 'item-more-action'
              ? played
                ? t`Mark unwatched`
                : t`Mark watched`
              : t`Watched`
          }
        >
          <ActionTip
            caption={caption}
            trigger={
              <IconButton
                data-ui="item-action"
                data-name="watched"
                data-active={played || undefined}
                intent={played ? 'primary-subtle' : 'gray-subtle'}
                className="rounded-full"
                icon={<BiCheck />}
                aria-label={played ? t`Mark unwatched` : t`Mark watched`}
                loading={setPlayed.isPending}
                onClick={() => setPlayed.mutate({ itemId, played: !played })}
              />
            }
          >
            {played ? t`Mark unwatched` : t`Mark watched`}
          </ActionTip>
        </Captioned>
      )}
      {offersFavourite(type, favorite) && (
        <Captioned
          ui={caption}
          name="favourite"
          label={
            caption === 'item-more-action'
              ? favorite
                ? t`Remove favourite`
                : t`Add favourite`
              : t`Favourite`
          }
        >
          <ActionTip
            caption={caption}
            trigger={
              <IconButton
                data-ui="item-action"
                data-name="favourite"
                data-active={favorite || undefined}
                intent={favorite ? 'alert-subtle' : 'gray-subtle'}
                className="rounded-full"
                icon={favorite ? <BiSolidHeart /> : <BiHeart />}
                aria-label={favorite ? t`Remove favourite` : t`Add favourite`}
                loading={setFavorite.isPending}
                onClick={() =>
                  setFavorite.mutate({ itemId, favorite: !favorite })
                }
              />
            }
          >
            {favorite ? t`Remove favourite` : t`Add favourite`}
          </ActionTip>
        </Captioned>
      )}
      {canDrop && type === 'Series' && (
        <Captioned
          ui={caption}
          name="drop"
          label={dropped ? t`Undrop show` : t`Drop`}
        >
          <ActionTip
            caption={caption}
            trigger={
              <IconButton
                data-ui="item-action"
                data-name="drop"
                data-active={dropped || undefined}
                aria-pressed={dropped}
                intent={dropped ? 'warning-subtle' : 'gray-subtle'}
                className="rounded-full"
                icon={dropped ? <BiSolidBookmarkMinus /> : <BiBookmarkMinus />}
                aria-label={dropped ? t`Undrop show` : t`Drop show`}
                loading={setDropped.isPending}
                onClick={() => setDropped.mutate({ itemId, dropped: !dropped })}
              />
            }
          >
            {dropped ? t`Undrop show` : t`Drop show`}
          </ActionTip>
        </Captioned>
      )}
    </>
  );
});
