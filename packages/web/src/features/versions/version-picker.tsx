import { useVersionFlag } from '@/lib/jellyfin/version-settings';
import { t } from '@lingui/core/macro';
import React from 'react';
import { toast } from 'sonner';
import { Drawer } from '@aiostreams/ui/drawer';
import { Modal } from '@aiostreams/ui/modal';
import { useMediaQuery } from '@aiostreams/ui/hooks/media-query';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  PRELOADED_MS,
  usePlaybackInfoOptions,
} from '@/lib/jellyfin/playback-info';
import { useItem, useKey } from '@/lib/jellyfin/queries';
import {
  downloadsHost,
  useAddDownloads,
  useFindDownloaded,
  type Download,
} from '@/lib/downloads';
import { chosenPlayer } from '@/lib/playback/player-choice';
import { streamsItself } from '@/lib/playback/stream';
import { markRememberedSelection } from '@/lib/playback/session';
import { stageVenaryoAutomaticIntent } from '@/lib/playback/venaryo-automatic';
import {
  discoverVenaryoAutomatic,
  firstPartyBase,
} from '@/lib/playback/venaryo-hls';
import { canOfferGrowingVod } from '@/lib/playback/venaryo-hls-browser';
import { useServerInfo } from '@/lib/jellyfin/server-info';
import { useSession } from '@/lib/jellyfin/session';
import { createDiscoveryTracker } from '@/lib/jellyfin/discovery-progress';
import { party } from '@/lib/party/party';
import {
  findVersion,
  lastVersions,
  playableSources,
} from '@/lib/playback/sources';
import { usePlay } from '@/features/player/use-play';
import { currentHost } from '@/lib/hosts';
import { useRestoreFocus } from '@/lib/input';
import { airsLater, itemSubtitle, itemTitle, ticksToMs } from '@/lib/format';
import { itemPath, navigate, to } from '@/lib/paths';
import { settings, useSetting } from '@/lib/settings';
import type {
  BaseItemDto,
  PlaybackInfoResponse,
  SourceInfo,
} from '@/lib/jellyfin/types';
import { type Request, Versions, focusSelf } from './version-list';
import { type Unaired, UnairedQuestion } from './unaired-question';
import { ExternalPrompt } from './external-prompt';
import { useArtBackground } from '@/lib/artwork/background';
import { ArtWash } from '@/components/shell/art-wash';

interface PickerValue {
  /** Authenticated background capability, never a user preference. */
  automaticAvailable: boolean;
  /** Lists the item's versions; nothing is resolved until this is called. */
  open(
    item: BaseItemDto,
    opts?: {
      startMs?: number;
      playing?: string;
      playlist?: string;
      replace?: boolean;
      /** A scoped action can consume a selection before normal navigation. */
      choose?: (source: SourceInfo, startMs: number) => boolean;
    }
  ): void;
  /**
   * What Play does (see `useStraightPlay`); a hold does the other. A `version`
   * plays straight, in place of the one remembered.
   */
  play(
    item: BaseItemDto,
    opts?: {
      startMs?: number;
      held?: boolean;
      version?: string;
      replace?: boolean;
      playlist?: string;
    }
  ): void;
  /**
   * Downloads the items, the first one's pick deciding the rest, or with
   * `replace` gives that download another version.
   */
  download(items: BaseItemDto[], opts?: { replace?: Download }): void;
  /** Runs `go`, asking first about an episode that hasn't aired yet. */
  askIfUnaired(
    items: BaseItemDto[],
    go: () => void,
    action?: Unaired['action']
  ): void;
}

const PickerContext = React.createContext<PickerValue | null>(null);

/** How long Play waits on a list that should come at once before showing it to wait in. */
const LIST_WAIT_MS = 350;

const onlyVersion = (info: PlaybackInfoResponse | undefined) => {
  const sources = playableSources(info);
  return sources.length === 1 ? sources[0] : undefined;
};

const isLive = (item: BaseItemDto) =>
  item.Type === 'TvChannel' || item.Type === 'Program';

/** A channel or programme plays straight, in the version it last played. */
const rememberedVersion = (
  item: BaseItemDto,
  startMs: number,
  base: string,
  userId: string
) =>
  startMs > 0 || isLive(item)
    ? lastVersions.get(item.Id!, base, userId)
    : undefined;

export function useStraightPlay(): (
  item: BaseItemDto,
  startMs: number
) => boolean {
  const [autoPlay] = useVersionFlag('autoPlayFirst');
  const { client, user } = useSession();
  return React.useCallback(
    (item, startMs) =>
      autoPlay ||
      isLive(item) ||
      !!rememberedVersion(item, startMs, client.base, user.Id!),
    [autoPlay, client.base, user.Id]
  );
}

/** Opens the picker once, then drops `pick` from the address. */
export function PickOnArrival({
  itemId,
  playlist,
}: {
  itemId: string;
  playlist?: string;
}) {
  const item = useItem(itemId);
  const picker = useVersionPicker();
  const opened = React.useRef(false);
  React.useEffect(() => {
    if (!item.data || opened.current) return;
    opened.current = true;
    picker.open(item.data, {
      startMs: ticksToMs(item.data.UserData?.PlaybackPositionTicks),
      playlist,
    });
    navigate(itemPath(item.data), { replace: true });
  }, [item.data, picker, playlist]);
  return null;
}

/** With the setting on, asks for the item's versions before Play does. */
export function usePreloadVersions(item: BaseItemDto | undefined) {
  const [preload] = useVersionFlag('preloadVersions');
  const queryClient = useQueryClient();
  const infoOptions = usePlaybackInfoOptions();
  const downloaded = useFindDownloaded();
  const id = item?.Id;
  const local = !!item && !!downloaded(item);
  React.useEffect(() => {
    if (preload && id && !local)
      void queryClient.prefetchQuery({
        ...infoOptions(id),
        staleTime: PRELOADED_MS,
      });
  }, [preload, id, local, queryClient, infoOptions]);
}

/** Generic player controls also render outside a title's version picker. */
export function useOptionalVersionPicker(): PickerValue | null {
  return React.useContext(PickerContext);
}

export function useVersionPicker(): PickerValue {
  const value = useOptionalVersionPicker();
  if (!value) throw new Error('useVersionPicker needs a VersionPickerProvider');
  return value;
}

export function VersionPickerProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const [request, setRequest] = React.useState<Request | null>(null);
  const shown = React.useRef(request);
  shown.current = request;
  const [external, setExternal] = React.useState<BaseItemDto | null>(null);
  const [unaired, setUnaired] = React.useState<Unaired | null>(null);
  const straight = useStraightPlay();
  const queryClient = useQueryClient();
  const infoOptions = usePlaybackInfoOptions();
  const playVersion = usePlay();
  const addDownloads = useAddDownloads();
  const downloaded = useFindDownloaded();
  const [autoPick] = useVersionFlag('autoPlayFirst');
  const { client, user } = useSession();
  const { startupSources } = useServerInfo();
  const { base } = client;
  const userId = user.Id!;
  const automatic = useQuery({
    queryKey: [...useKey(), 'venaryo-automatic-capability'],
    enabled:
      currentHost().name === 'browser' &&
      !!client.token &&
      !!firstPartyBase(base, window.location.href),
    queryFn: async ({ signal }) => {
      if (!canOfferGrowingVod() || signal.aborted) return null;
      return (
        (await discoverVenaryoAutomatic(
          client,
          window.location.href,
          signal
        )) ?? null
      );
    },
    staleTime: 30_000,
    retry: false,
  });
  const automaticAvailable = !!automatic.data;
  const automaticEpisodes = automatic.data === 'movies-and-episodes';
  const latest = React.useRef({
    straight,
    queryClient,
    infoOptions,
    playVersion,
    addDownloads,
    downloaded,
    autoPick,
    base,
    client,
    automaticAvailable,
    startupSources,
    automaticEpisodes,
    userId,
  });
  latest.current = {
    straight,
    queryClient,
    infoOptions,
    playVersion,
    addDownloads,
    downloaded,
    autoPick,
    base,
    client,
    automaticAvailable,
    startupSources,
    automaticEpisodes,
    userId,
  };

  const value = React.useMemo<PickerValue>(() => {
    // The version last played when resuming, else the first; the list when none plays.
    const playStraight = async (
      item: BaseItemDto,
      startMs: number,
      opts: { version?: string; replace?: boolean; playlist?: string } = {}
    ) => {
      const { queryClient, infoOptions, playVersion, base, userId } =
        latest.current;
      const { replace, playlist } = opts;
      const remembered = !opts.version
        ? rememberedVersion(item, startMs, base, userId)
        : undefined;
      const canRecoverBookmark =
        !!remembered?.timeline &&
        !playlist &&
        (item.Type === 'Movie' || item.Type === 'Episode') &&
        currentHost().name === 'browser' &&
        chosenPlayer().kind === 'app' &&
        !!firstPartyBase(base, window.location.href) &&
        settings.player.quality.read() === 0 &&
        settings.failover.enabled.read();
      if (remembered?.unavailable && !canRecoverBookmark) {
        // The earlier Continue already confirmed this source is gone.
        // Keep the resume point without automatically choosing a different cut.
        setRequest({ item, startMs, replace, playlist });
        return;
      }
      const last = opts.version ? { id: opts.version } : remembered;
      // The player page finds the exact named version before opening media.
      if (
        !currentHost().play &&
        chosenPlayer().kind !== 'link' &&
        party.state()?.status !== 'live'
      ) {
        if (
          !opts.version &&
          (startMs === 0 ? !last : Number.isFinite(startMs) && startMs > 0) &&
          !playlist &&
          (item.Type === 'Movie' || item.Type === 'Episode') &&
          currentHost().name === 'browser' &&
          chosenPlayer().kind === 'app' &&
          !!firstPartyBase(latest.current.base, window.location.href) &&
          settings.player.quality.read() === 0
        ) {
          // Native startup recovery belongs to the explicit Play action,
          // even if automatic mediated preparation is unavailable or declined.
          stageVenaryoAutomaticIntent(
            item.Id!,
            latest.current.client,
            item.Type === 'Episode'
              ? latest.current.automaticEpisodes
              : latest.current.automaticAvailable,
            latest.current.startupSources,
            startMs > 0
              ? {
                  sourceId: last?.id,
                  startMs: Math.round(startMs),
                  timeline: remembered?.timeline,
                }
              : undefined
          );
        }
        if (remembered?.id)
          markRememberedSelection(
            { itemId: item.Id!, sourceId: remembered.id, startMs, playlist },
            latest.current.client,
            !playlist &&
              startMs === 0 &&
              item.Type === 'TvChannel' &&
              currentHost().name === 'browser' &&
              chosenPlayer().kind === 'app'
          );
        navigate(to.play(item.Id!, last?.id ?? '', startMs, playlist), {
          replace,
        });
        return;
      }
      const notice = toast.loading(t`Finding a version…`);
      try {
        const info = await queryClient.fetchQuery(infoOptions(item.Id!));
        const sources = playableSources(info);
        const source = findVersion(sources, last) ?? sources[0];
        if (!source) setRequest({ item, startMs, replace, playlist });
        else
          await playVersion(item, {
            source,
            startMs,
            replace,
            playlist,
            onExternal: () => setExternal(item),
          });
      } catch {
        setRequest({ item, startMs, replace, playlist });
      } finally {
        setTimeout(() => toast.dismiss(notice));
      }
    };
    // A title with one version plays it. A list that should come at once, kept
    // or of a server's own files, is waited for so it shows no list at all.
    const listOrPlay = async (
      item: BaseItemDto,
      startMs: number,
      opts: { replace?: boolean; playlist?: string }
    ) => {
      const { queryClient, infoOptions, base } = latest.current;
      const discovery = createDiscoveryTracker();
      const options = infoOptions(item.Id!, undefined, {
        observeDiscovery: discovery.observe,
      });
      const soon =
        streamsItself(base) || !!queryClient.getQueryData(options.queryKey);
      const asked = queryClient.fetchQuery(options).catch(() => undefined);
      const quick = soon
        ? await Promise.race([
            asked,
            new Promise<null>((resolve) =>
              setTimeout(() => resolve(null), LIST_WAIT_MS)
            ),
          ])
        : null;
      const play = (id: string) =>
        void playStraight(item, startMs, { ...opts, version: id });
      if (quick !== null) {
        const only = onlyVersion(quick);
        if (only) return play(only.Id!);
        return setRequest({ item, startMs, ...opts, discovery });
      }
      const listed: Request = { item, startMs, ...opts, discovery };
      setRequest(listed);
      const only = onlyVersion(await asked);
      if (only && shown.current === listed) {
        setRequest(null);
        play(only.Id!);
      }
    };
    const askIfUnaired = (
      items: BaseItemDto[],
      go: () => void,
      action: Unaired['action'] = 'play'
    ) => {
      const item = items.find(airsLater);
      if (item) setUnaired({ item, go, action });
      else go();
    };
    return {
      automaticAvailable,
      askIfUnaired,
      open: (item, opts) =>
        askIfUnaired(opts?.playing ? [] : [item], () =>
          setRequest({
            item,
            startMs: opts?.startMs ?? 0,
            playing: opts?.playing,
            playlist: opts?.playlist,
            replace: opts?.replace,
            choose: opts?.choose,
          })
        ),
      play: (item, opts) => {
        const startMs = opts?.startMs ?? 0;
        const version = opts?.version;
        const replace = opts?.replace;
        const playlist = opts?.playlist;
        // Holding still lists the versions.
        const local = !opts?.held && latest.current.downloaded(item);
        if (
          local &&
          chosenPlayer().kind !== 'link' &&
          (!version || version === local.source!.Id)
        ) {
          navigate(to.play(item.Id!, local.source!.Id!, startMs, playlist), {
            replace,
          });
          return;
        }
        askIfUnaired([item], () => {
          if (
            version ||
            latest.current.straight(item, startMs) !== !!opts?.held
          )
            void playStraight(item, startMs, { version, replace, playlist });
          else if (opts?.held) setRequest({ item, startMs, replace, playlist });
          else void listOrPlay(item, startMs, { replace, playlist });
        });
      },
      download: (items, opts) => {
        if (!items.length || !downloadsHost()) return;
        askIfUnaired(
          opts?.replace ? [] : items,
          () => {
            // As Play does, the setting skips the list and takes the first version.
            if (latest.current.autoPick && !opts?.replace)
              void latest.current.addDownloads(items);
            else
              setRequest({
                item: items[0],
                startMs: 0,
                download: { items, replace: opts?.replace },
              });
          },
          'download'
        );
      },
    };
  }, [automaticAvailable]);
  const item = request?.item;
  useArtBackground(item, true);
  const [artPages] = useSetting(settings.theme.artBackground);
  const wash = artPages.includes('item');
  const open = !!request;
  // A sheet over the player, or where a short screen leaves a dialog no room.
  const short = useMediaQuery('(max-height: 500px)');
  const touch = useMediaQuery('(pointer: coarse)') && !currentHost().tv;
  // Kept while it closes, so it leaves the way it came.
  const [sheet, setSheet] = React.useState(false);
  const wantSheet = !!request?.playing || short;
  if (request && sheet !== wantSheet) setSheet(wantSheet);
  const restoreFocus = useRestoreFocus(open);
  const versions = request && (
    <Versions
      key={request.item.Id}
      request={request}
      compact={sheet}
      onDone={() => setRequest(null)}
      onExternal={() => {
        setExternal(request.item);
        setRequest(null);
      }}
    />
  );
  return (
    <PickerContext.Provider value={value}>
      {children}
      {sheet ? (
        <Drawer
          data-ui="dialog"
          data-name="versions"
          open={open}
          onOpenChange={(open) => !open && setRequest(null)}
          onOpenAutoFocus={touch ? focusSelf : undefined}
          onCloseAutoFocus={restoreFocus}
          title={item ? itemTitle(item) : t`Versions`}
          headerClass="sr-only"
          side="right"
          size="md"
          contentClass="flex flex-col gap-0 overflow-hidden p-0"
          closeClass="end-2 top-[calc(0.75rem+env(safe-area-inset-top))]"
        >
          {versions}
        </Drawer>
      ) : (
        <Modal
          data-ui="dialog"
          data-name="versions"
          open={open}
          onOpenChange={(open) => !open && setRequest(null)}
          onOpenAutoFocus={touch ? focusSelf : undefined}
          onCloseAutoFocus={restoreFocus}
          title={item ? itemTitle(item) : undefined}
          description={
            item?.Type === 'Episode'
              ? itemSubtitle(item)
              : item?.ProductionYear || undefined
          }
          contentClass="isolate flex w-full max-w-4xl flex-col gap-0 overflow-hidden p-0 max-md:h-[100dvh] max-md:rounded-none max-md:border-0 md:max-h-[85vh]"
          headerClass="relative z-[1] px-4 pb-3 pe-14 pt-5 text-start max-md:pt-[calc(1.25rem+env(safe-area-inset-top))] sm:px-5 sm:pe-14"
          closeClass="z-[2] max-md:top-[calc(1rem+env(safe-area-inset-top))]"
        >
          {wash && <ArtWash className="-z-10" />}
          {versions}
        </Modal>
      )}
      <ExternalPrompt item={external} onClose={() => setExternal(null)} />
      <UnairedQuestion asking={unaired} onClose={() => setUnaired(null)} />
    </PickerContext.Provider>
  );
}
