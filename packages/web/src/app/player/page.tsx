import { useMediaTitle } from '@/lib/media-title';
import { useVersionFlag } from '@/lib/jellyfin/version-settings';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import React from 'react';
import { createPortal } from 'react-dom';
import { toast } from 'sonner';
import { useQueryClient } from '@tanstack/react-query';
import {
  BiArrowBack,
  BiChevronDown,
  BiChevronUp,
  BiCopy,
  BiLayer,
  BiRefresh,
} from 'react-icons/bi';
import { Button } from '@aiostreams/ui/button';
import { copyToClipboard } from '@aiostreams/ui/utils/clipboard';
import { cn } from '@aiostreams/ui/core/styling';
import { useSession } from '@/lib/jellyfin/session';
import { useItem } from '@/lib/jellyfin/queries';
import {
  useLaterSubtitles,
  useMaxBitrate,
  retryPlaybackInfoWithin,
  usePlaybackInfo,
  usePlaybackInfoOptions,
  useNamedStartupPlaybackInfo,
  useSegments,
} from '@/lib/jellyfin/playback-info';
import { useRefreshAll } from '@/lib/jellyfin/watch-state';
import {
  findVersion,
  lastVersionOf,
  lastVersions,
  playableSources,
} from '@/lib/playback/sources';
import { type Live, useLive } from '@/lib/live-value';
import { chosenPlayer } from '@/lib/playback/player-choice';
import {
  directUrl,
  requiredHeaders,
  useYouTubeStream,
} from '@/lib/playback/stream';
import { nextVersions, noteStarted, noteFailed } from '@/lib/playback/failover';
import {
  browserRecoveryDescriptor,
  exactRecoverySource,
  matchesResumeEvidence,
  rememberResumeEvidence,
  nextLiveCandidate,
  persistentStallCandidate,
  scopedVersionLookup,
} from '@/lib/playback/persistent-stall';
import {
  streamsFromEngine,
  useEngineStart,
  useStandby,
} from '@/lib/playback/start';
import type { EngineStream } from '@/lib/streams';
import { PlaybackReporter } from '@/lib/playback/reporter';
import { currentHost } from '@/lib/hosts';
import { appBridge, appLog } from '@/lib/hosts/shell/bridge';
import { useFeature, useServerInfo } from '@/lib/jellyfin/server-info';
import {
  leaveFullscreen,
  usePlayerFullscreen,
} from '@/lib/playback/fullscreen';
import type { RecoveryPreferences } from '@/lib/playback/recovery-preferences';
import {
  canDispatchOpening,
  openingTimeLeft,
  OPENING_HARD_LIMIT_MS,
} from '@/lib/playback/progress-watchdog';
import { usePlayer } from '@/lib/playback/use-player';
import type { EngineFactory, StatsRow } from '@/lib/playback/engine';
import { videoEngine } from '@/lib/playback/video';
import { venaryoBrowserPlayback } from '@/lib/playback/venaryo-hls-browser';
import {
  allowsVenaryoBrowserFallback,
  type AutomaticVenaryoHlsPlayback,
} from '@/lib/playback/venaryo-hls';
import {
  automaticRanking,
  automaticDiscoveryBudget,
  claimDiscoveryRefresh,
  captureAutomaticRanking,
  candidateAfterDiscovery,
  rankedRecoveryCandidates,
  makeVenaryoNativeRetry,
  makeVenaryoStartupTransition,
  matchesAutomaticStartup,
  stageVenaryoStartupAlternate,
  nativePlaybackLookup,
  type VenaryoAutomaticIntent,
} from '@/lib/playback/venaryo-automatic';
import { useAutomaticVenaryoPlayback } from '@/lib/playback/venaryo-automatic-browser';
import { beginStartupReport } from '@/lib/playback/startup-diagnostic';
import { createNamedStartupRetry } from '@/lib/playback/named-startup-retry';
import {
  playPreparedVenaryo,
  type PreparedOpeningBudget,
} from '@/lib/playback/venaryo-automatic-engine';
import { playsWithWebGpu } from '@/lib/playback/player-choice';
import { webGpuEngine } from '@/lib/playback/webgpu';
import {
  transcodes,
  transcodeServer,
  transcodingEngine,
} from '@/lib/playback/transcoding';
import { mayConvert } from '@/lib/playback/quality';
import { serverChapters, trickplayFeed } from '@/lib/playback/trickplay';
import { useNowPlaying } from '@/lib/playback/now-playing';
import { usePlayingAnime } from '@/lib/playback/upscaling';
import {
  useShowPicks,
  useShowTrackPicks,
  withShowPick,
} from '@/lib/playback/show-tracks';
import type {
  PlayerOptions,
  PlayerController,
} from '@/lib/playback/controller';
import {
  settings,
  useSetting,
  type SubtitleStyle,
  type VideoFit,
} from '@/lib/settings';
import {
  SUBTITLE_LIFT_EASE,
  SUBTITLE_LIFT_MS,
  subtitleCss,
  subtitleHeight,
  subtitleLine,
  subtitleScale,
} from '@/lib/subtitles/style';
import {
  usePlaybackPrefs,
  type PlaybackPrefs,
} from '@/lib/jellyfin/user-config';
import { fullTitle } from '@/lib/format';
import { navigate, to, versionsPath } from '@/lib/paths';
import {
  canMinimise,
  closePlayback,
  minimisePlayback,
  playbackNow,
  playOn,
  reopenUnavailablePlayback,
  setLaunched,
  stopPlayback,
  usePlayback,
} from '@/lib/playback/session';
import { leaveAppPip, useAppPip } from '@/lib/hosts/shell/pip';
import {
  canUseDocumentPip,
  closeDocumentPip,
  onDocumentPipLeave,
  openDocumentPip,
  useDocumentPip,
} from '@/lib/playback/document-pip';
import { PictureInPicture } from '@/features/player/picture-in-picture';
import { noteChannelPlayed } from '@/features/live-tv/live-tv';
import { useZap, type Zap } from '@/features/player/live';
import { useAction } from '@/lib/input';
import { MiniPlayer, type MiniVideoPlace } from '@/features/player/mini-player';
import { noteLastPlayed } from '@/lib/last-played';
import { PlayerControls } from '@/features/player/controls';
import { countPlayedOn, useUpNextPrompt } from '@/features/player/next-episode';
import { useSegmentSkip, type SegmentSkip } from '@/features/player/segments';
import {
  useVersionPicker,
  VersionPickerProvider,
} from '@/features/versions/version-picker';
import { chapterSegments, guessedSegments } from '@/lib/playback/chapters';
import type {
  BaseItemDto,
  MediaSegmentDto,
  MediaStream,
  SourceInfo,
} from '@/lib/jellyfin/types';
import { useDownloadOf, type Download } from '@/lib/downloads';
import { Cover } from '@/features/player/cover';
import { party, useParty } from '@/lib/party/party';
import {
  leavePartyPlayback,
  usePartyBinding,
  usePartyNeighbours,
} from '@/lib/party/follow';
import { usePlayForParty } from '@/lib/party/actions';
import { usePartyPlayer } from '@/lib/party/playback';
import { PartyLayer } from '@/features/party/party-layer';
import { useRemotePlayer } from '@/features/remote/remote-target';
import { useOpenRemoteSheet } from '@/features/remote/remote-sheet';
import { indexForTrack } from '@/lib/remote/tracks';
import { useLatest } from '@/hooks/use-latest';
import { openPartySheet } from '@/features/party/sheet-state';
import { usePlaylistEdits, usePlaylistName } from '@/lib/playlists';

interface QualityPlaybackIntent {
  positionMs: number;
  paused: boolean;
  previouslyPlayed: boolean;
  recovery?: RecoveryPreferences;
}

interface PlayerProps {
  mini: boolean;
  item: BaseItemDto;
  source: SourceInfo;
  playSessionId: string | null;
  startMs: number;
  prefs: PlaybackPrefs;
  launched?: PlayerOptions['launched'];
  local?: Download;
  /** A scoped ready worker, never a native watch-reporting session ID. */
  venaryoPrepared?: AutomaticVenaryoHlsPlayback;
  onVenaryoDeclined?: (opening?: PreparedOpeningBudget) => void;
  onVenaryoNativeRetry?: (
    startMs: number,
    paused: boolean,
    recovery?: RecoveryPreferences,
    manualRetry?: true
  ) => void;
  selectionReport?: Omit<
    import('@/lib/playback/startup-diagnostic').SelectionReport,
    'Failover'
  >;
  attemptedMediatedSourceId?: string;
  onAutomaticTerminalUnplayable?: PlayerOptions['onAutomaticTerminalUnplayable'];
  onNamedStartupRetry?: PlayerOptions['onNamedStartupRetry'];
  retryPaused?: boolean;
  retryRecovery?: RecoveryPreferences;
  allowPersistentStallFailover?: boolean;
  automaticStartupUntilMs?: number;
  continuedOpeningUntilMs?: number;
  /** This exact source already produced playback before its renderer was replaced. */
  previouslyPlayed?: boolean;
  /** A YouTube version's stream. */
  youTube?: string;
  /** A version the app's engine streams, where it serves it. */
  engine?: { url: string; stream?: EngineStream };
  /** Whether the cover still hides the player, until its first frame. */
  onCovered(covered: boolean): void;
  /** The playlist it was started from. */
  playlist?: string;
  onQuality?(bitrate: number, intent: QualityPlaybackIntent): void;
  /** Loads the version again from there. */
  onReload?(positionMs: number): void;
}

/**
 * The page keeps no scrollbar, or the space reserved for one, over the video,
 * and no backdrop (see PageBackground).
 */
export function usePlayerPage(enabled = true) {
  React.useLayoutEffect(() => {
    if (!enabled) return;
    const html = document.documentElement;
    const previous = [html.style.overflowY, html.style.scrollbarGutter];
    html.style.overflowY = 'hidden';
    html.style.scrollbarGutter = 'auto';
    html.classList.add('playing');
    return () => {
      [html.style.overflowY, html.style.scrollbarGutter] = previous;
      html.classList.remove('playing');
    };
  }, [enabled]);
}

export const OBJECT_FIT: Record<VideoFit, string> = {
  fit: 'object-contain',
  crop: 'object-cover',
  stretch: 'object-fill',
};

export function pageEngines(
  video: React.RefObject<HTMLVideoElement | null>
): EngineFactory[] {
  const own = videoEngine(video);
  return playsWithWebGpu() ? [webGpuEngine(video), own] : [own];
}

interface PlayerPageProps {
  itemId: string;
  sourceId: string;
  startMs: number;
  playlist?: string;
  mini: boolean;
  venaryoAutomatic?: VenaryoAutomaticIntent;
}

export function PlayerPage(props: PlayerPageProps) {
  return (
    <VersionPickerProvider>
      <PlayerSession {...props} />
    </VersionPickerProvider>
  );
}

function PlayerSession({
  itemId,
  sourceId,
  startMs,
  playlist,
  mini,
  venaryoAutomatic,
}: PlayerPageProps) {
  const download = useDownloadOf(itemId);
  // A finished download plays its own file, with or without the server.
  const local =
    download?.state === 'done' &&
    download.local &&
    download.source &&
    (!sourceId || sourceId === download.source.Id)
      ? download
      : undefined;
  const { client, user } = useSession();
  const fetched = useItem(itemId);
  const item = { ...fetched, data: fetched.data ?? local?.item };
  useMediaTitle(mini ? undefined : item.data);
  // Pinned once found: a refreshed version list must not restart playback.
  const [playing, setPlaying] = React.useState<Omit<
    PlayerProps,
    | 'startMs'
    | 'onCovered'
    | 'playlist'
    | 'mini'
    | 'onQuality'
    | 'onAutomaticTerminalUnplayable'
    | 'attemptedMediatedSourceId'
  > | null>(null);
  const [restart, setRestart] = React.useState<{
    at: number;
    n: number;
    paused?: boolean;
    recovery?: RecoveryPreferences;
    manualPreparedRetry?: true;
    qualityChange?: {
      owner: NonNullable<ReturnType<typeof playbackNow>>;
      viewer: typeof client;
      itemId: string;
      sourceId: string;
      until: number;
      previouslyPlayed: boolean;
    };
    continuation?: {
      owner: NonNullable<ReturnType<typeof playbackNow>>;
      viewer: typeof client;
      itemId: string;
      sourceId: string;
      previouslyPlayed: boolean;
      opening?: { until: number; recoverOpening: boolean };
      preparedLookup?: object;
    };
  }>();
  const manualPreparedRetry = restart?.manualPreparedRetry
    ? restart
    : undefined;
  const canRetryNamed = useFeature('refreshVersions');
  const canRenewRunning = useFeature('renewSource');
  const requestNamedRetry = useNamedStartupPlaybackInfo();
  const [namedRetry] = React.useState(() =>
    createNamedStartupRetry<SourceInfo>()
  );
  const latestNamedRetry = useLatest({
    playing,
    continuation: restart?.continuation,
    client,
    itemId,
    canRetryNamed,
    canRenewRunning,
    requestNamedRetry,
  });
  const retryNamed: NonNullable<PlayerOptions['onNamedStartupRetry']> = async (
    _at,
    signal,
    intent
  ) => {
    const here = latestNamedRetry.current;
    const prior = here.playing;
    const owner = playbackNow();
    if (
      !here.canRetryNamed ||
      (intent().running && !here.canRenewRunning) ||
      !owner ||
      !prior?.source.Id ||
      prior.venaryoPrepared ||
      prior.launched ||
      prior.local ||
      prior.youTube ||
      prior.engine ||
      prior.source.IsInfiniteStream ||
      prior.source.VenaryoRequiresMediation ||
      transcodes(prior.source)
    )
      return false;
    return namedRetry({
      sourceId: prior.source.Id,
      requireRenewed: intent().running,
      signal,
      stillOwns: () =>
        playbackNow() === owner &&
        latestNamedRetry.current.playing === prior &&
        latestNamedRetry.current.client === here.client &&
        latestNamedRetry.current.itemId === here.itemId,
      fetch: (signal) =>
        here.requestNamedRetry(here.itemId, prior.source.Id!, signal),
      accept: (source, playSessionId) => {
        if (
          source.IsInfiniteStream ||
          source.Type === 'Placeholder' ||
          source.VenaryoRequiresMediation ||
          transcodes(source)
        )
          return false;
        const {
          positionMs,
          paused,
          running,
          previouslyPlayed,
          opening,
          recovery,
        } = intent();
        if (
          !canDispatchOpening(opening?.until) ||
          !Number.isFinite(positionMs) ||
          positionMs < 0 ||
          (running &&
            (!source.Path ||
              source.Path === prior.source.Path ||
              directUrl(here.client, here.itemId, source) ===
                directUrl(here.client, here.itemId, prior.source)))
        )
          return false;
        const previous = here.continuation;
        const preparedLookup =
          previous?.owner === owner &&
          previous.viewer === here.client &&
          previous.itemId === here.itemId &&
          previous.sourceId === prior.source.Id
            ? previous.preparedLookup
            : undefined;
        setPlaying({ ...prior, source, playSessionId });
        setRestart((r) => ({
          at: positionMs,
          n: (r?.n ?? 0) + 1,
          paused,
          recovery,
          qualityChange: r?.qualityChange,
          continuation:
            previouslyPlayed || opening
              ? {
                  owner,
                  viewer: here.client,
                  itemId: here.itemId,
                  sourceId: prior.source.Id!,
                  previouslyPlayed,
                  opening,
                  preparedLookup,
                }
              : undefined,
        }));
        return true;
      },
    });
  };
  const [instead, setInstead] = React.useState<string>();
  const nativeContinuation = React.useRef<string | undefined>(undefined);
  const retiredOpening = React.useRef<{
    budget: PreparedOpeningBudget;
    owner: NonNullable<ReturnType<typeof playbackNow>>;
    viewer: typeof client;
    itemId: string;
  }>(undefined);
  const [autoPlay] = useVersionFlag('autoPlayFirst');
  const activePlayback = playbackNow();
  const retired = retiredOpening.current;
  const preparedFallbackUntil =
    !restart &&
    playing &&
    !playing.venaryoPrepared &&
    retired &&
    retired.owner === activePlayback &&
    retired.viewer === client &&
    retired.itemId === itemId &&
    retired.budget.sourceId === playing.source.Id
      ? retired.budget.until
      : undefined;
  const previous = restart?.continuation;
  const continuation =
    previous &&
    previous.owner === activePlayback &&
    previous.viewer === client &&
    previous.itemId === itemId &&
    (previous.sourceId === playing?.source.Id ||
      (!playing &&
        previous.preparedLookup &&
        previous.sourceId === instead &&
        nativeContinuation.current === instead))
      ? previous
      : undefined;
  const continuedOpening = continuation?.opening;
  const qualityChange = restart?.qualityChange;
  const manualQuality =
    qualityChange &&
    qualityChange.owner === activePlayback &&
    qualityChange.viewer === client &&
    qualityChange.itemId === itemId &&
    qualityChange.sourceId === (playing?.source.Id ?? instead)
      ? qualityChange
      : undefined;
  const previouslyPlayed =
    continuation?.previouslyPlayed === true ||
    manualQuality?.previouslyPlayed === true;
  const preparedRetry = manualPreparedRetry ?? continuation?.preparedLookup;
  const namedOverride = manualQuality ?? preparedRetry;
  const rescue =
    activePlayback &&
    'itemId' in activePlayback &&
    activePlayback.itemId === itemId &&
    activePlayback.sourceId === sourceId &&
    activePlayback.rescue?.viewer === client &&
    !instead &&
    !local
      ? activePlayback.rescue
      : undefined;
  const automaticSelection =
    !manualPreparedRetry &&
    !qualityChange &&
    venaryoAutomatic?.viewer === client &&
    venaryoAutomatic?.itemId === itemId &&
    matchesAutomaticStartup(venaryoAutomatic, sourceId, startMs) &&
    !playlist &&
    (!instead || nativeContinuation.current === instead) &&
    !local;
  const automaticStartupUntilMs = previouslyPlayed
    ? undefined
    : (rescue?.startupUntil ??
      (automaticSelection ? venaryoAutomatic?.startupUntil : undefined));
  const pendingUntil = !playing
    ? (manualQuality?.until ?? automaticStartupUntilMs)
    : undefined;
  const [, checkOpeningDeadline] = React.useReducer(
    (count: number) => count + 1,
    0
  );
  React.useEffect(() => {
    if (pendingUntil === undefined) return;
    const timer = setTimeout(
      checkOpeningDeadline,
      Math.ceil(openingTimeLeft(pendingUntil))
    );
    return () => clearTimeout(timer);
  }, [pendingUntil]);
  const openingExpired = !canDispatchOpening(pendingUntil);
  const selectedByUser = automaticSelection && !restart;
  const ownsRankedOpening =
    selectedByUser ||
    (automaticSelection && !previouslyPlayed && !!continuedOpening);
  const routeChoice = activePlayback?.selectionKind;
  const explicitSelection =
    automaticSelection || rescue?.automatic
      ? undefined
      : routeChoice === 'manual'
        ? routeChoice
        : !!sourceId && !startMs && !playlist
          ? 'named'
          : undefined;
  const preparingMediated =
    !openingExpired && selectedByUser && venaryoAutomatic?.prepareMediated;
  const negotiatingEntry = preparingMediated && !item.data && !item.error;
  const automatic = useAutomaticVenaryoPlayback(
    client,
    itemId,
    (preparingMediated &&
      (item.data?.Type === 'Movie' || item.data?.Type === 'Episode')) ||
      (!!playing?.venaryoPrepared && venaryoAutomatic?.viewer === client)
  );
  const prepared = automatic.lease;
  // Set with the accepted lease, in the same action rather than a later
  // effect that a very early failure could outrun.
  const attemptedMediatedSourceId =
    venaryoAutomatic?.viewer === client && venaryoAutomatic.itemId === itemId
      ? automatic.attemptedSourceId
      : undefined;
  const queryClient = useQueryClient();
  const infoOptions = usePlaybackInfoOptions();
  const latestAutomatic = useLatest({
    client,
    itemId,
    mini,
    playing,
    ownsRankedOpening,
    venaryoAutomatic,
    infoOptions,
  });
  const [onAutomaticTerminalUnplayable] = React.useState(() =>
    makeVenaryoStartupTransition(
      () => {
        const here = latestAutomatic.current;
        const current = playbackNow();
        return !!(
          here.ownsRankedOpening &&
          !here.mini &&
          (here.playing?.item.Type === 'Movie' ||
            here.playing?.item.Type === 'Episode') &&
          !here.playing.launched &&
          !here.playing.local &&
          !here.playing.engine &&
          !here.playing.youTube &&
          !here.playing.source.IsInfiniteStream &&
          here.venaryoAutomatic &&
          current?.venaryoAutomatic === here.venaryoAutomatic &&
          settings.player.quality.read() === 0
        );
      },
      async (signal) => {
        const { infoOptions, itemId, playing, venaryoAutomatic } =
          latestAutomatic.current;
        if (!playing?.source.Id || !venaryoAutomatic) return;
        const owner = playbackNow();
        const failed = playing.source.Id;
        const attempted = venaryoAutomatic.alternate?.attempted ?? [];
        const current = () =>
          !signal.aborted &&
          playbackNow() === owner &&
          latestAutomatic.current.venaryoAutomatic === venaryoAutomatic &&
          latestAutomatic.current.playing?.source.Id === failed &&
          settings.failover.enabled.read() &&
          settings.player.quality.read() === 0 &&
          attempted.length + 1 < (venaryoAutomatic.sourceLimit ?? 6) &&
          canDispatchOpening(venaryoAutomatic.startupUntil);
        return candidateAfterDiscovery(
          current,
          (refresh) =>
            queryClient.fetchQuery(infoOptions(itemId, undefined, { refresh })),
          (info) => {
            const remaining = rankedRecoveryCandidates(
              playableSources(info),
              failed,
              attempted,
              automaticRanking(venaryoAutomatic)
            ).map((entry) => entry.Id!);
            return remaining.length
              ? { id: remaining[0], following: remaining.slice(1) }
              : undefined;
          },
          () =>
            claimDiscoveryRefresh(automaticDiscoveryBudget(venaryoAutomatic))
        );
      },
      ({ id: next, following }, at, report) => {
        const { itemId, playing, venaryoAutomatic } = latestAutomatic.current;
        if (
          venaryoAutomatic &&
          (venaryoAutomatic.alternate?.attempted.length ?? 0) + 1 >=
            (venaryoAutomatic.sourceLimit ?? 6)
        )
          report?.('source-limit');
        else if (
          venaryoAutomatic?.startupUntil !== undefined &&
          performance.now() >= venaryoAutomatic.startupUntil
        )
          report?.('startup-expired');
        // Only the exact automatic action may hand off to another named
        // source. No shared failure-map writes or manual source changes.
        if (
          !playing?.source.Id ||
          !venaryoAutomatic ||
          !stageVenaryoStartupAlternate(
            venaryoAutomatic,
            playing.source.Id,
            next,
            at,
            following
          )
        )
          return false;
        playOn({ itemId, sourceId: next, startMs: at });
        return true;
      }
    )
  );
  const startupOwner =
    selectedByUser && startMs === 0 ? venaryoAutomatic : undefined;
  const strictNamed =
    !!sourceId || !!rescue || !!startupOwner || !!namedOverride;
  const native =
    !openingExpired && !negotiatingEntry && !automatic.pending && !prepared;
  const { explicit, useRankedList } = nativePlaybackLookup(sourceId, instead);
  const lookupUntil =
    pendingUntil === undefined && rescue?.lookupUntil === undefined
      ? undefined
      : Math.min(pendingUntil ?? Infinity, rescue?.lookupUntil ?? Infinity);
  const lookupWindow =
    lookupUntil !== undefined &&
    activePlayback &&
    !mini &&
    !namedOverride &&
    (automaticSelection || (rescue?.automatic && !rescue.paused)) &&
    settings.failover.enabled.read()
      ? {
          until: lookupUntil,
          current: () =>
            playbackNow() === activePlayback &&
            settings.failover.enabled.read(),
        }
      : undefined;
  const listed = usePlaybackInfo(itemId, {
    lookupWindow,
    enabled: native && !local && useRankedList,
  });
  React.useEffect(() => {
    if (automaticSelection && venaryoAutomatic && listed.data)
      captureAutomaticRanking(venaryoAutomatic, playableSources(listed.data));
  }, [automaticSelection, venaryoAutomatic, listed.data]);
  const named = explicit || playableSources(listed.data)[0]?.Id || undefined;
  const info = usePlaybackInfo(itemId, {
    sourceId: named,
    lookupWindow:
      lookupWindow &&
      retired &&
      retired.owner === activePlayback &&
      retired.viewer === client &&
      retired.itemId === itemId &&
      retired.budget.sourceId === named
        ? {
            ...lookupWindow,
            until: Math.min(lookupWindow.until, retired.budget.until),
          }
        : lookupWindow,
    recovery:
      namedOverride ??
      rescue ??
      startupOwner ??
      (sourceId &&
      activePlayback &&
      'itemId' in activePlayback &&
      activePlayback.itemId === itemId &&
      activePlayback.sourceId === sourceId
        ? activePlayback
        : undefined),
    enabled:
      native &&
      !local &&
      !!named &&
      (rescue?.lookupUntil === undefined || !!lookupWindow),
  });
  const playback = usePlaybackPrefs();
  const picks = useShowPicks();
  useSessionPage(mini);
  const { discard } = automatic;
  const decline = React.useCallback(() => {
    discard();
    setPlaying((current) => (current?.venaryoPrepared ? null : current));
  }, [discard]);
  React.useEffect(() => {
    if (!prepared || playing) return;
    if (prepared.lost.aborted) return decline();
    prepared.lost.addEventListener('abort', decline, { once: true });
    return () => prepared.lost.removeEventListener('abort', decline);
  }, [prepared, playing, decline]);
  const changeQuality = (bitrate: number, intent: QualityPlaybackIntent) => {
    const owner = playbackNow();
    const id = playing?.source.Id;
    if (
      !owner ||
      !('itemId' in owner) ||
      owner.itemId !== itemId ||
      !id ||
      !Number.isFinite(bitrate) ||
      bitrate < 0 ||
      !Number.isFinite(intent.positionMs) ||
      intent.positionMs < 0
    )
      return;
    const until = performance.now() + OPENING_HARD_LIMIT_MS;
    settings.player.quality.write(bitrate);
    if (playing?.venaryoPrepared) discard();
    setInstead(id);
    setRestart((r) => ({
      at: intent.positionMs,
      n: (r?.n ?? 0) + 1,
      paused: intent.paused,
      recovery: intent.recovery,
      qualityChange: {
        owner,
        viewer: client,
        itemId,
        sourceId: id,
        until,
        previouslyPlayed: intent.previouslyPlayed,
      },
    }));
    setPlaying(null);
  };
  const reload = React.useCallback(
    (at: number) => setRestart((r) => ({ at, n: (r?.n ?? 0) + 1 })),
    []
  );
  const [covered, setCovered] = React.useState(true);
  const sources = local ? [local.source!] : playableSources(info.data);
  const selectedSource =
    prepared?.source ??
    (native
      ? named
        ? rescue
          ? exactRecoverySource(
              sources,
              named,
              startMs,
              rescue.durationMs,
              !!rescue.live
            )
          : strictNamed && sources.filter((s) => s.Id === named).length !== 1
            ? undefined
            : sources.find((s) => s.Id === named)
        : sources[0]
      : undefined);
  // The scoped continuation of an HTTP preparation is still a named HTTP
  // source, not a finder for a different renderer or an unrelated version.
  const resumeTimeline =
    startMs > 0
      ? (rescue?.timeline ??
        (automaticSelection &&
        (venaryoAutomatic?.alternate || venaryoAutomatic?.resume?.replacement)
          ? venaryoAutomatic?.resume?.timeline
          : undefined))
      : undefined;
  const source =
    (selectedSource &&
      resumeTimeline &&
      !matchesResumeEvidence(selectedSource, resumeTimeline, startMs)) ||
    (preparedRetry &&
      selectedSource &&
      (selectedSource.IsInfiniteStream ||
        selectedSource.Type === 'Placeholder' ||
        selectedSource.aiostreams?.ytId ||
        streamsFromEngine(selectedSource)))
      ? undefined
      : selectedSource;
  const channel = item.data?.Type === 'TvChannel';
  const gone =
    native &&
    !playing &&
    !!item.data &&
    (info.data ? !source : useRankedList && !!listed.error);
  // A named version that is gone: its release from another addon, else the
  // first where the setting skips the list.
  let standIn: SourceInfo | undefined;
  if (gone && info.data && !instead && !channel && !strictNamed) {
    const last = lastVersions.get(itemId, client.base, user.Id!);
    standIn =
      findVersion(
        sources,
        !last?.unavailable && last?.id === named ? last : undefined
      ) ?? (autoPlay ? sources[0] : undefined);
    if (standIn) setInstead(standIn.Id!);
  }
  const missing = gone && !standIn;
  const missingRemembered =
    missing &&
    !rescue &&
    !startupOwner &&
    !!sourceId &&
    named === sourceId &&
    !info.error &&
    !!info.data &&
    sources.length > 0 &&
    !sources.some((offer) => offer.Id === sourceId) &&
    activePlayback?.rememberedViewer === client
      ? activePlayback
      : undefined;
  React.useEffect(() => {
    // A failed discovery or a copied/manual URL proves nothing about the
    // viewer's saved choice. A named reply with real alternatives but no
    // match lets only this viewer stop remembering the exact missing source.
    if (missingRemembered && playbackNow() === missingRemembered)
      lastVersions.markUnavailable(itemId, client.base, user.Id!, sourceId);
  }, [missingRemembered, itemId, client.base, user.Id, sourceId]);
  const orphanIntent =
    selectedByUser &&
    venaryoAutomatic &&
    (startMs === 0 || venaryoAutomatic.resume?.timeline)
      ? venaryoAutomatic
      : undefined;
  const orphanRescue =
    rescue?.automatic && !rescue.paused && (startMs === 0 || rescue.timeline)
      ? rescue
      : undefined;
  const orphanOwner = orphanIntent ?? orphanRescue;
  const handledMissing = React.useRef<object | undefined>(undefined);
  const [findingAlternate, setFindingAlternate] = React.useState(false);
  const latestOrphanLookup = useLatest({ queryClient, infoOptions });
  const hasNamedReply = !!info.data;
  React.useEffect(() => {
    if (
      !missing ||
      !native ||
      !orphanOwner ||
      !named ||
      mini ||
      !hasNamedReply ||
      handledMissing.current === orphanOwner ||
      playbackNow() !== activePlayback ||
      !settings.failover.enabled.read() ||
      settings.player.quality.read() !== 0
    )
      return;
    handledMissing.current = orphanOwner;
    const timeline = orphanIntent?.resume?.timeline ?? orphanRescue?.timeline;
    const ranking = orphanIntent
      ? automaticRanking(orphanIntent)
      : orphanRescue?.ranking;
    const attempted = [
      ...new Set([
        ...(orphanIntent?.alternate?.attempted ??
          orphanRescue?.attempted ??
          []),
        named,
      ]),
    ];
    const limit = orphanIntent?.sourceLimit ?? orphanRescue?.limit ?? 6;
    if (attempted.length >= limit) return;
    const deadline = Math.min(
      orphanIntent?.startupUntil ?? orphanRescue?.startupUntil ?? Infinity,
      orphanRescue?.lookupUntil ?? Infinity
    );
    let current = true;
    const owns = () =>
      current &&
      playbackNow() === activePlayback &&
      settings.failover.enabled.read() &&
      settings.player.quality.read() === 0 &&
      canDispatchOpening(deadline);
    const lookup = latestOrphanLookup.current;
    setFindingAlternate(true);
    const discoveryBudget = orphanIntent
      ? automaticDiscoveryBudget(orphanIntent)
      : (orphanRescue?.discoveryBudget ?? { used: false });
    // A named lookup is not a ranked list. Reconcile against the authenticated
    // list; a vanished source may leave only stale failed IDs in the memo.
    // Never open a returned URL, and share one forced refresh across handoffs.
    void scopedVersionLookup(
      owns,
      (currentLookup) =>
        candidateAfterDiscovery(
          currentLookup,
          (refresh) =>
            lookup.queryClient.fetchQuery({
              ...lookup.infoOptions(itemId, undefined, {
                full: startMs > 0,
                refresh,
              }),
              // Even the ordinary reconciliation cannot use an older client
              // cache after the named server response contradicted that list.
              staleTime: 0,
            }),
          (info) => {
            const candidates = rankedRecoveryCandidates(
              playableSources(info),
              named,
              attempted,
              ranking
            );
            const ids = (
              startMs > 0
                ? candidates.filter(
                    (entry) =>
                      timeline &&
                      matchesResumeEvidence(entry, timeline, startMs)
                  )
                : candidates
            ).map((entry) => entry.Id!);
            return ids.length ? ids : undefined;
          },
          () => claimDiscoveryRefresh(discoveryBudget)
        ),
      ([id, ...others]) => {
        if (!id) return false;
        if (orphanIntent) {
          if (
            !stageVenaryoStartupAlternate(
              orphanIntent,
              named,
              id,
              startMs,
              others
            )
          )
            return false;
          playOn({ itemId, sourceId: id, startMs });
        } else if (orphanRescue) {
          // Preserve the original recovery budget and verified timeline after
          // a selected replacement itself vanished before opening.
          playOn({ itemId, sourceId: id, startMs }, 'automatic-failover', {
            ...orphanRescue,
            attempted,
            discoveryBudget,
          });
        } else return false;
        return true;
      },
      undefined,
      Math.min(12_000, openingTimeLeft(deadline))
    ).finally(() => {
      if (current) setFindingAlternate(false);
    });
    return () => {
      current = false;
      setFindingAlternate(false);
      // Do not cancel a query shared by the details screen.
    };
  }, [
    missing,
    native,
    orphanOwner,
    orphanIntent,
    orphanRescue,
    activePlayback,
    named,
    mini,
    hasNamedReply,
    itemId,
    startMs,
    latestOrphanLookup,
  ]);
  const zap = useZap(item.data, channel);
  const youTubeId = playing ? undefined : source?.aiostreams?.ytId;
  const youTube = useYouTubeStream(youTubeId);
  const fromEngine =
    !playing && !local && !prepared && !!source && streamsFromEngine(source);
  const engine = useEngineStart(client, itemId, source, fromEngine);
  const engineStream = playing?.engine?.stream;
  React.useEffect(() => () => engineStream?.close(), [engineStream]);
  const opened = engine.opened;
  const won = opened && opened.source.Id !== source?.Id ? opened : null;
  const fromLink =
    playing &&
    !namedOverride &&
    !playing.engine &&
    !playing.launched &&
    !playing.local &&
    !playing.youTube &&
    !playing.source.IsInfiniteStream
      ? playing.source
      : undefined;
  const standby = useStandby(client, itemId, fromLink, covered);
  const winner = won ?? standby;
  // A later version that won plays under its own id, which switching versions goes by.
  React.useEffect(() => {
    if (!winner || namedOverride) return;
    winner.stream?.close();
    playOn(
      { itemId, sourceId: winner.source.Id!, startMs, playlist },
      'automatic-race'
    );
  }, [winner, itemId, startMs, playlist, namedOverride]);
  const miniNow = React.useRef(mini);
  miniNow.current = mini;
  React.useEffect(() => {
    if (!missing || !item.data || strictNamed) return;
    // In the mini player, a title moved on to has no page to list its versions on.
    if (miniNow.current) {
      closePlayback();
      if (channel) toast.error(t`Nothing plays on this channel right now.`);
    }
    // A channel stays in the player, which zaps on from it.
    else if (!channel)
      navigate(versionsPath(item.data, playlist), { replace: true });
  }, [missing, item.data, itemId, playlist, channel, strictNamed]);
  React.useEffect(() => {
    if (playing) noteLastPlayed(playing.item, playing.source);
  }, [playing]);
  if (
    !playing &&
    canDispatchOpening(pendingUntil) &&
    item.data &&
    source &&
    (!prepared || !prepared.lost.aborted) &&
    (!youTubeId || youTube.data) &&
    (!fromEngine || (opened && !won)) &&
    !playback.isLoading &&
    !picks.isLoading
  ) {
    const player = chosenPlayer();
    setPlaying({
      item: item.data,
      source,
      playSessionId: prepared ? null : (info.data?.PlaySessionId ?? null),
      venaryoPrepared: prepared,
      onVenaryoDeclined: prepared
        ? (opening) => {
            const owner = playbackNow();
            if (!owner || owner.venaryoAutomatic !== venaryoAutomatic) return;
            if (opening?.sourceId === prepared.sourceId)
              retiredOpening.current = {
                budget: opening,
                owner,
                viewer: client,
                itemId,
              };
            decline();
          }
        : undefined,
      onVenaryoNativeRetry:
        prepared && venaryoAutomatic
          ? makeVenaryoNativeRetry(
              venaryoAutomatic,
              prepared.sourceId,
              () => playbackNow()?.venaryoAutomatic,
              (id, at, paused, recovery, manualRetry) => {
                // Stay in this player. Replacing the route could hand a stale
                // retry to an unrelated manual play with identical parameters.
                const owner = playbackNow();
                if (!owner || owner.venaryoAutomatic !== venaryoAutomatic)
                  return;
                discard();
                nativeContinuation.current = id;
                setInstead(id);
                setRestart((r) => ({
                  at,
                  n: (r?.n ?? 0) + 1,
                  paused,
                  recovery,
                  manualPreparedRetry: manualRetry,
                  // The non-manual callback is only reachable after the
                  // retired preparation previously reported playback.
                  continuation: !manualRetry
                    ? {
                        previouslyPlayed: true,
                        preparedLookup: {},
                        owner,
                        viewer: client,
                        itemId,
                        sourceId: id,
                      }
                    : undefined,
                }));
                setPlaying(null);
              }
            )
          : undefined,
      prefs: withShowPick(playback.prefs, picks.data, item.data),
      launched: player.kind === 'launched' ? player : undefined,
      local,
      youTube: youTube.data ?? undefined,
      engine: opened ? { url: opened.url, stream: opened.stream } : undefined,
    });
  }

  const loading =
    !openingExpired &&
    (negotiatingEntry ||
      automatic.pending ||
      (prepared?.lost.aborted ?? false) ||
      (!item.data && item.isLoading) ||
      (useRankedList && listed.isLoading) ||
      info.isLoading ||
      findingAlternate ||
      playback.isLoading ||
      picks.isLoading ||
      youTube.isLoading ||
      (fromEngine && !engine.opened && !engine.failed) ||
      (missing && !channel && !strictNamed));
  useFullWindowFor(mini || (!playing && !loading));
  const failed = openingExpired
    ? t`This version didn't start.`
    : missing && channel
      ? t`Nothing plays on this channel right now.`
      : youTubeId && !youTube.data
        ? t`This video didn't load.`
        : engine.failed
          ? t`This version didn't start.`
          : t`This version is no longer available.`;
  const needsChoices =
    !loading &&
    !!item.data &&
    (openingExpired || (!!(sourceId || namedOverride || named) && !source));
  const failure = needsChoices ? (
    <NamedChoiceFailure
      item={item.data!}
      sourceId={namedOverride ? (instead ?? sourceId) : sourceId}
      message={failed}
      startMs={namedOverride ? (restart?.at ?? startMs) : startMs}
      playlist={playlist}
      mini={mini}
      zap={zap}
    />
  ) : mini ? (
    <MiniPlayer item={item.data} error={loading ? undefined : failed} />
  ) : (
    <Failure itemId={itemId} message={failed} zap={zap} />
  );
  if (mini && !playing) return failure;
  return (
    <>
      {!mini && (
        <Cover
          item={item.data}
          hidden={!!playing && !covered}
          status={
            engine.status ??
            ((findingAlternate || !sourceId) && !playing && loading
              ? t`Finding a version…`
              : undefined)
          }
        />
      )}
      {playing ? (
        <Player
          // This page grants at most one prepared lifetime. A warm native
          // result can replace it without an intermediate empty render.
          key={`${playing.venaryoPrepared ? 'prepared' : 'native'}:${restart?.n ?? 0}`}
          {...playing}
          selectionReport={{
            Kind:
              manualPreparedRetry || manualQuality
                ? 'manual'
                : restart && explicitSelection
                  ? explicitSelection
                  : restart || instead
                    ? 'retry'
                    : selectedByUser
                      ? venaryoAutomatic?.alternate
                        ? 'automatic-alternate'
                        : 'automatic-first'
                      : (playbackNow()?.selectionKind ??
                        (playlist
                          ? 'playlist'
                          : startMs > 0
                            ? 'resume'
                            : sourceId
                              ? 'named'
                              : 'unscoped')),
            ...(ownsRankedOpening && {
              Ordinal: (venaryoAutomatic?.alternate?.attempted.length ?? 0) + 1,
              Limit: venaryoAutomatic?.sourceLimit,
            }),
            Available: playableSources(listed.data).length || undefined,
          }}
          startMs={restart?.at ?? startMs}
          playlist={playlist}
          onCovered={setCovered}
          mini={mini}
          onQuality={changeQuality}
          attemptedMediatedSourceId={attemptedMediatedSourceId}
          onAutomaticTerminalUnplayable={
            ownsRankedOpening && startMs === 0
              ? onAutomaticTerminalUnplayable
              : undefined
          }
          onNamedStartupRetry={canRetryNamed ? retryNamed : undefined}
          allowPersistentStallFailover={
            !manualPreparedRetry &&
            !manualQuality &&
            (!sourceId || automaticSelection || !!rescue?.automatic) &&
            (!instead || nativeContinuation.current === instead) &&
            !playlist &&
            !mini &&
            (!restart ||
              !!restart.recovery ||
              !!continuedOpening?.recoverOpening ||
              previouslyPlayed) &&
            settings.player.quality.read() === 0
          }
          automaticStartupUntilMs={automaticStartupUntilMs}
          continuedOpeningUntilMs={
            manualQuality?.until ??
            continuedOpening?.until ??
            preparedFallbackUntil
          }
          previouslyPlayed={previouslyPlayed}
          retryPaused={restart?.paused ?? rescue?.paused}
          retryRecovery={restart?.recovery ?? rescue?.preferences}
          onReload={reload}
        />
      ) : loading ? null : (
        failure
      )}
    </>
  );
}

/** The page of what the session plays, which the layout draws whether full or mini. */
export function useSessionPage(mini: boolean) {
  usePlayerPage(!mini);
  const host = currentHost();
  usePlayerFullscreen((!host.player || !!host.fullscreen) && !mini);
  // Unless the next player's page took over.
  React.useEffect(
    () => () => {
      const open = playbackNow();
      if (!open || open.mini) leaveAppPip();
      if (!open) closeDocumentPip();
    },
    []
  );
}

/** The window shrunk to the video takes its size back for what it can't show. */
export function useFullWindowFor(needed: boolean) {
  React.useEffect(() => {
    if (needed) leaveAppPip();
  }, [needed]);
}

/**
 * The end of the file plays on or stops; a ref, since the player needs the
 * handler before the prompt that decides it exists. Stopping closes a player
 * in its own window, which playing on keeps.
 */
function useEnded(item: BaseItemDto, mini: boolean, close?: () => void) {
  const latestClose = React.useRef(close);
  latestClose.current = close;
  const small = React.useRef(mini);
  small.current = mini;
  const stop = React.useCallback(() => {
    latestClose.current?.();
    if (small.current) closePlayback();
    else stopPlayback(to.item(item.Id!));
  }, [item.Id]);
  const ended = React.useRef(stop);
  const onEnded = React.useCallback(() => ended.current(), []);
  const connect = (next: ReturnType<typeof useUpNextPrompt>) => {
    ended.current = () => {
      if (!next.autoplay || !next.next) return stop();
      void next.playOn().then((ok) => {
        if (!ok) stop();
      });
    };
  };
  return { stop, onEnded, connect };
}

function useSwitchVersion(
  item: BaseItemDto,
  source: SourceInfo,
  player: PlayerController,
  playlist?: string
) {
  const picker = useVersionPicker();
  return () =>
    picker.open(item, {
      startMs: player.playhead.positionMs,
      playing: source.Id ?? undefined,
      playlist,
    });
}

function useNextLiveVersion(
  item: BaseItemDto,
  source: SourceInfo,
  playlist?: string
) {
  const queryClient = useQueryClient();
  const infoOptions = usePlaybackInfoOptions();
  const { client } = useSession();
  const { startupSources } = useServerInfo();
  return async (
    guard: () => boolean,
    preferences: RecoveryPreferences
  ): Promise<boolean> => {
    const owner = playbackNow();
    if (
      !owner ||
      !('itemId' in owner) ||
      !item.Id ||
      owner.itemId !== item.Id ||
      !source.Id
    )
      return false;
    const prior = owner.rescue?.viewer === client ? owner.rescue : undefined;
    // A manually pinned channel source must not be silently replaced.
    if (
      (owner.sourceId &&
        !prior?.automatic &&
        owner.automaticChannelViewer !== client) ||
      (owner.sourceId && owner.sourceId !== source.Id)
    )
      return false;
    const attempted = [...new Set([...(prior?.attempted ?? []), source.Id])];
    const limit = prior?.limit ?? startupSources ?? 6;
    const valid = () =>
      playbackNow() === owner &&
      guard() &&
      settings.failover.enabled.read() &&
      attempted.length < limit;
    return scopedVersionLookup(
      valid,
      async () => {
        const info = await queryClient.fetchQuery(
          infoOptions(item.Id!, undefined, { full: true })
        );
        return nextLiveCandidate(playableSources(info), source.Id!, attempted);
      },
      (next) => {
        // A fresh live source starts at its live edge; never carry a VOD clock.
        playOn(
          { itemId: item.Id!, sourceId: next.Id!, startMs: 0, playlist },
          'automatic-failover',
          {
            viewer: client,
            preferences: { ...preferences, crossSource: true },
            paused: false,
            automatic: true,
            live: true,
            attempted,
            limit,
            durationMs: 0,
          }
        );
        return true;
      }
    );
  };
}

function useNextVersion(
  item: BaseItemDto,
  source: SourceInfo,
  played: React.RefObject<boolean>,
  playlist?: string
) {
  const queryClient = useQueryClient();
  const infoOptions = usePlaybackInfoOptions();
  const { client } = useSession();
  const latest = useLatest({ item, source, client });
  const mounted = React.useRef(false);
  React.useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const move = async (
    startMs: number,
    preferences: RecoveryPreferences,
    paused: boolean,
    durationMs: number,
    guard: () => boolean,
    stalled?: { signal: AbortSignal; until: number },
    onDispatch?: () => void
  ): Promise<boolean> => {
    const owner = playbackNow();
    if (
      !owner ||
      !('itemId' in owner) ||
      owner.itemId !== item.Id ||
      (owner.sourceId && owner.sourceId !== source.Id) ||
      !Number.isFinite(startMs) ||
      startMs < 0
    )
      return false;
    const prior = owner.rescue?.viewer === client ? owner.rescue : undefined;
    const intent =
      owner.venaryoAutomatic?.viewer === client
        ? owner.venaryoAutomatic
        : undefined;
    const startupUntil = played.current
      ? undefined
      : (prior?.startupUntil ?? intent?.startupUntil);
    const lookupUntil = stalled
      ? Math.min(stalled.until, startupUntil ?? Infinity)
      : undefined;
    const attempted = [
      ...new Set([
        ...(prior?.attempted ?? intent?.alternate?.attempted ?? []),
        source.Id!,
      ]),
    ];
    const limit = prior?.limit ?? intent?.sourceLimit ?? 6;
    if (!source.Id || attempted.length >= limit) return false;
    const runtime =
      durationMs || prior?.durationMs || (source.RunTimeTicks ?? 0) / 10000;
    const owns = () =>
      mounted.current &&
      playbackNow() === owner &&
      (startupUntil === undefined || performance.now() < startupUntil) &&
      latest.current.item.Id === item.Id &&
      latest.current.source.Id === source.Id &&
      latest.current.client === client &&
      settings.failover.enabled.read() &&
      guard() &&
      (!stalled ||
        (!stalled.signal.aborted &&
          canDispatchOpening(lookupUntil) &&
          settings.player.quality.read() === 0));
    // Never carry a nonzero playback position to an unverified timeline.
    // A terminal failure on the legacy/manual playback path retains its own policy.
    // Playback which really started may encounter a new incident later.
    // An unopened replacement instead shares the existing action budget.
    const discoveryBudget = played.current
      ? { used: false }
      : (prior?.discoveryBudget ??
        (intent && automaticDiscoveryBudget(intent)) ?? { used: false });
    const matchTimeline =
      !!stalled ||
      (startMs > 0 &&
        (!!intent || prior?.automatic === true || !owner.sourceId));
    if (!stalled) noteFailed(client, item.Id!, source);
    return scopedVersionLookup(
      owns,
      (current) =>
        candidateAfterDiscovery(
          current,
          (refresh) => {
            const query = () =>
              queryClient.fetchQuery(
                infoOptions(item.Id!, undefined, {
                  full: matchTimeline,
                  refresh,
                })
              );
            // Retain the existing quota window for the one permitted refresh.
            // Never cancel a shared version list on behalf of one viewer.
            return stalled && lookupUntil !== undefined
              ? retryPlaybackInfoWithin(
                  query,
                  { until: lookupUntil, current },
                  stalled.signal
                )
              : query();
          },
          (info) => {
            const ordered = playableSources(info);
            const automatic = !!intent || prior?.automatic === true;
            const ranking = intent ? automaticRanking(intent) : prior?.ranking;
            let remaining = automatic
              ? rankedRecoveryCandidates(
                  ordered,
                  source.Id!,
                  attempted,
                  ranking
                )
              : nextVersions(client, item.Id!, ordered, source).filter(
                  (entry) => entry.Id && !attempted.includes(entry.Id)
                );
            // Carry the same verified proof from selection through the fresh named
            // read. A later response must not silently alter an audio role.
            const same = ordered.filter((entry) => entry.Id === source.Id);
            const timeline =
              matchTimeline && startMs > 0
                ? (() => {
                    // Once a renderer has played, its current selected role wins
                    // over the earlier bookmark or a freshly advertised default.
                    const measured =
                      source.VenaryoSourceRuntimeVerified === true
                        ? source
                        : same.length === 1
                          ? same[0]
                          : source;
                    const actual = rememberResumeEvidence(
                      source,
                      preferences.audio?.meaning,
                      measured
                    );
                    return played.current
                      ? actual
                      : (prior?.timeline ?? intent?.resume?.timeline ?? actual);
                  })()
                : undefined;
            if (matchTimeline && startMs > 0) {
              if (!timeline) return;
              remaining = remaining.filter((entry) =>
                matchesResumeEvidence(entry, timeline, startMs)
              );
            }
            const next = matchTimeline
              ? persistentStallCandidate(
                  ordered.filter(
                    (entry) =>
                      entry.Id === source.Id || remaining.includes(entry)
                  ),
                  source,
                  startMs,
                  runtime,
                  automatic ? remaining : undefined,
                  timeline
                )
              : remaining[0];
            return next ? { next, timeline } : undefined;
          },
          () =>
            (!!stalled || !!intent || prior?.automatic === true) &&
            claimDiscoveryRefresh(discoveryBudget)
        ),
      ({ next, timeline }) => {
        if (!next.Id || next.Id === source.Id) return false;
        onDispatch?.();
        // eslint-disable-next-line lingui/no-unlocalized-strings -- internal diagnostic
        appLog('info', 'failover: moving to next version');
        playOn(
          { itemId: item.Id!, sourceId: next.Id, startMs, playlist },
          stalled ? 'automatic-stall' : 'automatic-failover',
          {
            viewer: client,
            preferences: { ...preferences, crossSource: true },
            paused,
            attempted,
            limit,
            durationMs: runtime,
            ranking: intent ? automaticRanking(intent) : prior?.ranking,
            discoveryBudget,
            timeline,
            startupUntil,
            lookupUntil,
            automatic:
              !!stalled || !!prior?.automatic || !!intent || !owner.sourceId,
          }
        );
        return true;
      },
      stalled?.signal
    );
  };
  return move;
}
/** Reports the playback the way a Jellyfin client does once it starts. */
function useReporting(
  player: PlayerController,
  {
    item,
    source,
    playSessionId,
  }: Pick<PlayerProps, 'item' | 'source' | 'playSessionId'>,
  browserObservation: boolean
) {
  const { client, user } = useSession();
  const state = React.useRef(player.state);
  state.current = player.state;
  const tracks = useLatest(() => {
    const streams = source.MediaStreams ?? [];
    return {
      audio: indexForTrack(
        streams,
        player.audioTracks,
        'audio',
        player.state.audio
      ),
      subtitle: indexForTrack(
        streams,
        player.subtitleTracks,
        'subtitle',
        player.state.subtitle
      ),
    };
  });
  const reporter = React.useRef<PlaybackReporter | null>(null);
  const refreshAll = useRefreshAll();
  const refresh = React.useRef(refreshAll);
  refresh.current = refreshAll;
  const { started, paused, stream } = player.state;
  const session = stream ? stream.playSessionId : playSessionId;
  const liveStreamId = stream?.liveStreamId;
  const transcoded = !!stream;
  // A server that sends the object without the feature numbers versions by position.
  const lasting = useFeature('versions') || !source.aiostreams;

  // The actual engine selection can disambiguate a multilingual source.
  // Only its matching semantic hash is stored, never the raw track title.
  const selectedAudioMeaning = player.recoveryPreferences?.()?.audio?.meaning;
  React.useEffect(() => {
    if (started && lasting && source.Id)
      lastVersions.set(
        item.Id!,
        client.base,
        user.Id!,
        lastVersionOf(source, selectedAudioMeaning)
      );
  }, [
    started,
    lasting,
    item.Id,
    client.base,
    user.Id,
    source,
    selectedAudioMeaning,
  ]);
  React.useEffect(() => {
    if (started && item.Type === 'TvChannel')
      noteChannelPlayed(user.Id!, item.Id!);
  }, [started, user.Id, item.Type, item.Id]);

  const live = !!source.IsInfiniteStream;
  React.useEffect(() => {
    if (!started) return;
    const current = new PlaybackReporter(
      client,
      {
        itemId: item.Id!,
        mediaSourceId: source.Id!,
        playSessionId: session,
        userId: user.Id,
        browserObservation,
        live,
        transcode: transcoded ? { liveStreamId } : undefined,
      },
      () => ({
        ms: player.playhead.positionMs,
        paused: state.current.paused,
        durationMs: state.current.durationMs,
        ...tracks.current(),
      })
    );
    current.start();
    reporter.current = current;
    const onHide = () => void current.stop();
    window.addEventListener('pagehide', onHide);
    return () => {
      window.removeEventListener('pagehide', onHide);
      // The position it leaves is what the pages behind offer to resume; live keeps none.
      void current.stop().then(() => {
        if (!live) refresh.current();
      });
      reporter.current = null;
    };
  }, [
    started,
    client,
    user.Id,
    item.Id,
    source.Id,
    session,
    live,
    transcoded,
    liveStreamId,
    browserObservation,
  ]);

  React.useEffect(() => {
    reporter.current?.progress(paused ? 'Pause' : 'Unpause');
  }, [paused]);

  const { audio, subtitle } = player.state;
  React.useEffect(() => {
    reporter.current?.progress('AudioTrackChange');
  }, [audio]);
  React.useEffect(() => {
    reporter.current?.progress('SubtitleTrackChange');
  }, [subtitle]);
}

function NamedChoiceFailure({
  item,
  sourceId,
  message,
  startMs,
  playlist,
  mini,
  zap,
}: {
  item: BaseItemDto;
  sourceId: string;
  message: string;
  startMs: number;
  playlist?: string;
  mini: boolean;
  zap?: Zap;
}) {
  const picker = useVersionPicker();
  const onVersions = () => {
    const owner = playbackNow();
    picker.open(item, {
      startMs,
      playlist,
      replace: !mini,
      choose: (source, at) =>
        playbackNow() !== owner ||
        (source.Id === sourceId &&
          reopenUnavailablePlayback(owner, {
            itemId: item.Id!,
            sourceId,
            startMs: at,
            playlist,
          })),
    });
  };
  return mini ? (
    <MiniPlayer item={item} error={message} onVersions={onVersions} />
  ) : (
    <Failure
      itemId={item.Id!}
      message={message}
      onVersions={onVersions}
      zap={zap}
    />
  );
}

function Failure({
  itemId,
  message,
  item,
  source,
  onVersions,
  retry,
  zap,
}: {
  itemId: string;
  message: string;
  item?: BaseItemDto;
  source?: SourceInfo;
  onVersions?: () => void;
  retry?: { label: string; run(): void };
  zap?: Zap;
}) {
  const { client } = useSession();
  const step = zap?.step;
  const leave = () => stopPlayback(to.item(itemId));
  // A TV's Back would look for the navigation, which the player covers.
  useAction('back', leave);
  useAction('live.channelUp', () => step?.(1) ?? false, !!step);
  useAction('live.channelDown', () => step?.(-1) ?? false, !!step);
  const link =
    item && source && !source.VenaryoRequiresMediation && !currentHost().tv
      ? directUrl(client, item.Id!, source)
      : null;
  return (
    <div
      data-ui="player-error"
      className="fixed inset-0 z-20 flex items-center justify-center bg-black/90 p-6"
    >
      <div className="max-w-md space-y-4 text-center">
        <p className="text-lg font-semibold [overflow-wrap:anywhere]">
          {message}
        </p>
        <div className="flex flex-col justify-center gap-2 sm:flex-row">
          <Button
            intent="gray-outline"
            className="rounded-full"
            leftIcon={<BiArrowBack className="rtl:-scale-x-100" />}
            autoFocus={!onVersions && !retry && !step}
            onClick={leave}
          >
            <Trans>Back</Trans>
          </Button>
          {retry && (
            <Button
              intent="white"
              className="rounded-full"
              leftIcon={<BiRefresh />}
              autoFocus
              onClick={retry.run}
            >
              {retry.label}
            </Button>
          )}
          {onVersions && (
            <Button
              intent={retry ? 'gray-outline' : 'white'}
              className="rounded-full"
              leftIcon={<BiLayer />}
              autoFocus={!retry}
              onClick={onVersions}
            >
              <Trans>Other versions</Trans>
            </Button>
          )}
          {step && (
            <>
              <Button
                data-name="previous-channel"
                intent="gray-outline"
                className="rounded-full"
                leftIcon={<BiChevronUp />}
                onClick={() => step(-1)}
              >
                <Trans>Previous channel</Trans>
              </Button>
              <Button
                data-name="next-channel"
                intent={retry || onVersions ? 'gray-outline' : 'white'}
                className="rounded-full"
                leftIcon={<BiChevronDown />}
                autoFocus={!retry && !onVersions}
                onClick={() => step(1)}
              >
                <Trans>Next channel</Trans>
              </Button>
            </>
          )}
          {link && (
            <Button
              intent="gray-outline"
              className="rounded-full"
              leftIcon={<BiCopy />}
              onClick={() =>
                copyToClipboard(link, {
                  onSuccess: () => toast.success(t`Stream link copied`),
                  onError: () => toast.error(t`Could not copy the link`),
                })
              }
            >
              <Trans>Copy link</Trans>
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

function windowSize(source: SourceInfo): { width: number; height: number } {
  const video = source.MediaStreams?.find((s) => s.Type === 'Video');
  const ratio =
    video?.Width && video.Height ? video.Width / video.Height : 16 / 9;
  const area = 480 * 270;
  return {
    width: Math.round(Math.sqrt(area * ratio)),
    height: Math.round(Math.sqrt(area / ratio)),
  };
}

/** Sized from the video's height, as a cue is by default; Firefox reads a percentage against the page font. */
function cueCss(style: SubtitleStyle): string {
  const css = subtitleCss(style);
  return `video::cue {
    font-size: calc(${subtitleScale(style)} * 5vh);
    font-weight: ${css.fontWeight};
    color: ${css.color};
    background-color: ${css.backgroundColor};
    text-shadow: ${css.textShadow};
    ${css.fontFamily ? `font-family: ${css.fontFamily};` : ''}
  }`;
}

/** For a player that draws no subtitles, placed and sized as the page's own video draws cues. */
function SubtitleText({
  text,
  style,
  lift,
  framed,
}: {
  text: string;
  style: SubtitleStyle;
  lift: number;
  framed?: boolean;
}) {
  const { fontWeight, fontFamily, color, backgroundColor, textShadow } =
    subtitleCss(style);
  const raise = subtitleHeight(style, lift) - subtitleHeight(style);
  const unit = framed ? 'cqh' : 'vh';
  return (
    <div
      data-ui="player-subtitle"
      className={cn(
        'pointer-events-none inset-x-0 flex justify-center px-[5%] text-center transition-transform motion-reduce:transition-none',
        // Over the engine's canvas.
        framed ? 'absolute z-[2]' : 'fixed'
      )}
      style={{
        bottom: `${100 - subtitleLine(style)}%`,
        transform: `translateY(${-raise}${unit})`,
        transitionDuration: `${SUBTITLE_LIFT_MS}ms`,
        transitionTimingFunction: SUBTITLE_LIFT_EASE,
      }}
    >
      {/* Each line takes its own direction, as native cues do. */}
      <span
        className="whitespace-pre-line px-2 [unicode-bidi:plaintext]"
        style={{
          fontSize: `calc(${subtitleScale(style)} * 5${unit})`,
          fontWeight,
          fontFamily,
          color,
          backgroundColor,
          textShadow,
        }}
      >
        {text}
      </span>
    </div>
  );
}

/** What another device queues goes into the playlist this plays from: after this title, or at the end. */
function useQueue(item: BaseItemDto, playlist?: string) {
  const edits = usePlaylistEdits();
  const name = usePlaylistName(playlist) ?? '';
  if (!playlist) return undefined;
  return (itemIds: string[], soon: boolean) =>
    void edits.add(playlist, itemIds, soon ? item.Id! : undefined).then(
      (added) => added && toast.success(t`Added to ${name}`),
      () => toast.error(t`Could not add to ${name}`)
    );
}

export function useKeepAwake(player: PlayerController, own: boolean) {
  const awake = own && player.state.started && !player.state.paused;
  React.useEffect(() => {
    const { keepAwake } = currentHost();
    if (!awake || !keepAwake) return;
    keepAwake(true);
    return () => keepAwake(false);
  }, [awake]);
}

/**
 * The server's segments and the ones the file's chapters name: where both have
 * a kind, the chapters' when preferred, else the server's. Guesses from
 * chapter lengths fill the kinds neither has.
 */
function useShownSegments(
  item: BaseItemDto,
  segments: MediaSegmentDto[] | null | undefined,
  player: PlayerController
) {
  const { chapters } = player;
  const { durationMs } = player.state;
  const [preferChapters] = useSetting(settings.playback.chapterSkips);
  const episode = item.Type === 'Episode';
  return React.useMemo(() => {
    const named = chapterSegments(chapters ?? [], durationMs);
    const server = segments ?? [];
    const guessed = episode ? guessedSegments(chapters ?? [], durationMs) : [];
    const kinds = new Set<string>();
    return (
      preferChapters ? [named, server, guessed] : [server, named, guessed]
    ).flatMap((source) => {
      const added = source.filter((s) => !kinds.has(String(s.Type)));
      added.forEach((s) => kinds.add(String(s.Type)));
      return added;
    });
  }, [segments, chapters, durationMs, preferChapters, episode]);
}

/**
 * The host's player beneath the page, which stays transparent from the first
 * paint, or the page's own video. The page's cover hides the wait for the
 * first frame; a player in its own window keeps it behind the controls that
 * drive it.
 */
function Player({
  item,
  source,
  playSessionId,
  startMs,
  prefs,
  launched,
  local,
  youTube,
  engine,
  venaryoPrepared,
  onVenaryoDeclined,
  onVenaryoNativeRetry,
  attemptedMediatedSourceId,
  selectionReport,
  onAutomaticTerminalUnplayable,
  onNamedStartupRetry,
  retryPaused,
  retryRecovery,
  allowPersistentStallFailover,
  automaticStartupUntilMs,
  continuedOpeningUntilMs,
  previouslyPlayed,
  onCovered,
  playlist,
  mini,
  onQuality,
  onReload,
}: PlayerProps) {
  const { client, user } = useSession();
  const openRemote = useOpenRemoteSheet();
  const video = React.useRef<HTMLVideoElement>(null);
  const [hostPlayer] = React.useState(() => currentHost().player);
  const maxBitrate = useMaxBitrate();
  const [quality] = useSetting(settings.player.quality);
  // A version the server converts plays its conversion; one the page's
  // engines can't read goes to it last.
  const [engines] = React.useState((): EngineFactory[] => {
    const page = () => videoEngine(video);
    if (venaryoPrepared)
      return [
        playPreparedVenaryo(
          page(),
          venaryoPrepared,
          (opening) => onVenaryoDeclined?.(opening),
          (at, paused, recovery, manualRetry) =>
            onVenaryoNativeRetry?.(at, paused, recovery, manualRetry),
          t`The stream stopped loading.`
        ),
      ];
    if (source.VenaryoRequiresMediation)
      return [
        venaryoBrowserPlayback(
          page(),
          client,
          () => video.current,
          undefined,
          t`The stream stopped loading.`,
          allowsVenaryoBrowserFallback({
            host: currentHost().name,
            appPlayer: chosenPlayer().kind === 'app' && !launched,
            quality,
          })
        ),
      ];
    if (local?.local || youTube || engine)
      return hostPlayer ? [hostPlayer] : pageEngines(video);
    const server = transcodeServer(client, user.Id!, item.Id!, maxBitrate);
    if (transcodes(source))
      return [transcodingEngine(hostPlayer ?? page(), server)];
    if (hostPlayer) return [hostPlayer];
    const browser = pageEngines(video);
    if (
      allowsVenaryoBrowserFallback({
        host: currentHost().name,
        appPlayer: chosenPlayer().kind === 'app' && !launched,
        quality,
      })
    ) {
      const own = browser.length - 1;
      browser[own] = venaryoBrowserPlayback(
        browser[own],
        client,
        () => video.current,
        attemptedMediatedSourceId
      );
    }
    return [
      ...browser,
      ...(source.SupportsTranscoding
        ? [transcodingEngine(page(), server)]
        : []),
    ];
  });
  usePlayingAnime(item);
  const close = React.useRef<() => void>(undefined);
  const ended = useEnded(item, mini, () => close.current?.());
  const { connect } = ended;
  const playlistItemId = usePartyBinding(item.Id!);
  // What the party plays opens paused, until the party starts it.
  const [startPaused] = React.useState(
    () => !!playlistItemId || retryPaused === true
  );
  const inParty = !!useParty();
  const playForParty = usePlayForParty();
  const queued = usePartyNeighbours(playlistItemId);
  const stopEnded = ended.stop;
  const stop = React.useCallback(() => {
    if (playlistItemId) leavePartyPlayback();
    stopEnded();
  }, [playlistItemId, stopEnded]);
  const minimise =
    canMinimise() && !launched
      ? () => minimisePlayback(to.item(item.Id!))
      : undefined;
  React.useEffect(() => {
    setLaunched(!!launched);
    return () => setLaunched(false);
  }, [launched]);
  const docked = !!usePlayback()?.docked;
  // A party's player stops, whatever the setting; a preview's goes back to it.
  const back = () => {
    if (docked && !playlistItemId && !launched) minimisePlayback(to.live());
    else if (
      minimise &&
      !playlistItemId &&
      settings.player.back.read() === 'minimise'
    )
      minimise();
    else stop();
  };
  const onEnded = React.useCallback(() => {
    if (!playlistItemId) return ended.onEnded();
    const state = party.state();
    const more = !!state && state.queue.length > state.playingIndex + 1;
    party.request(
      more ? { type: 'NextItem', playlistItemId } : { type: 'Stop' }
    );
  }, [playlistItemId, ended]);
  const nextLiveVersion = useNextLiveVersion(item, source, playlist);
  const played = React.useRef(!!previouslyPlayed);
  const nextVersion = useNextVersion(item, source, played, playlist);
  const zap = useZap(item, item.Type === 'TvChannel');
  const [subtitleStyle] = useSetting(settings.subtitle.style);
  const localSubtitle = React.useCallback(
    (stream: MediaStream) => {
      const at = local?.subtitleStreams?.indexOf(stream.Index!) ?? -1;
      return at >= 0 ? (local?.local?.subtitles[at] ?? null) : null;
    },
    [local]
  );
  const convertible =
    !!onQuality &&
    !!source.SupportsTranscoding &&
    mayConvert(user) &&
    !local?.local &&
    !youTube &&
    !engine &&
    !launched;
  // A download plays offline, and a YouTube video has none of these.
  const fromServer = React.useMemo(() => {
    if (local?.local || youTube) return {};
    const chapters = serverChapters(item);
    return {
      chapters: chapters.length ? chapters : undefined,
      pictures: venaryoPrepared
        ? undefined
        : trickplayFeed(client, item, source),
    };
  }, [local, youTube, client, item, source, venaryoPrepared]);
  const laterSubtitles = useLaterSubtitles(
    item.Id!,
    source,
    !local?.local && !venaryoPrepared && !source.VenaryoRequiresMediation
  );
  const diagSession = venaryoPrepared?.diagnostic?.session ?? playSessionId;
  const diagOffer = venaryoPrepared?.diagnostic?.offer ?? source.VenaryoOfferId;
  const diagnosticsEnabled = !!(
    !local?.local &&
    !youTube &&
    !hostPlayer &&
    !source.IsInfiniteStream &&
    item.Id &&
    source.Id &&
    diagSession &&
    diagOffer
  );
  const own = usePlayer(engines, {
    startDiagnostics: diagnosticsEnabled
      ? () =>
          beginStartupReport(
            (path, body, signal) =>
              client.request('POST', path, {
                body,
                signal,
                connectivity: false,
              }),
            {
              ItemId: item.Id!,
              MediaSourceId: source.Id!,
              PlaySessionId: diagSession!,
            },
            diagOffer!,
            selectionReport && {
              ...selectionReport,
              Failover: settings.failover.enabled.read(),
            }
          )
      : undefined,
    client,
    item,
    url: local?.local
      ? local.local.video
      : (venaryoPrepared?.url ??
        youTube ??
        engine?.url ??
        directUrl(client, item.Id!, source)),
    headers:
      local?.local || venaryoPrepared ? undefined : requiredHeaders(source),
    subtitleUrl: local ? localSubtitle : undefined,
    laterSubtitles,
    source,
    startMs,
    onEnded,
    automaticStartupUntilMs,
    continuedOpeningUntilMs,
    previouslyPlayed,
    monitorProgress:
      !playlistItemId &&
      !hostPlayer &&
      !launched &&
      !engine &&
      !local &&
      !youTube &&
      (source.IsInfiniteStream
        ? item.Type === 'TvChannel'
        : !!venaryoPrepared || browserRecoveryDescriptor(source)),
    onClosed: stop,
    onAdvance: (next) => {
      countPlayedOn();
      playOn({
        itemId: next.itemId,
        sourceId: next.source.Id!,
        startMs: next.startMs,
        playlist: next.playlist,
      });
    },
    // A party plays one version for everyone.
    onLiveFailed: playlistItemId ? undefined : nextLiveVersion,
    onFailover:
      playlistItemId ||
      selectionReport?.Kind === 'manual' ||
      selectionReport?.Kind === 'named'
        ? undefined
        : nextVersion,
    onPersistentStall:
      allowPersistentStallFailover &&
      (item.Type === 'Movie' || item.Type === 'Episode') &&
      (!!venaryoPrepared || browserRecoveryDescriptor(source)) &&
      !playlistItemId &&
      !hostPlayer &&
      !launched &&
      !engine &&
      !local &&
      !youTube &&
      !source.IsInfiniteStream
        ? (
            at,
            durationMs,
            signal,
            lookupUntil,
            guard,
            preferences,
            onDispatch
          ) =>
            nextVersion(
              at,
              preferences,
              false,
              durationMs,
              guard,
              { signal, until: lookupUntil },
              onDispatch
            )
        : undefined,
    onAutomaticTerminalUnplayable,
    onNamedStartupRetry:
      !playlistItemId &&
      !hostPlayer &&
      !launched &&
      !venaryoPrepared &&
      !engine &&
      !local &&
      !youTube &&
      !source.VenaryoRequiresMediation &&
      !transcodes(source)
        ? onNamedStartupRetry
        : undefined,
    stream: engine?.stream,
    thumbnails: engine || venaryoPrepared ? false : undefined,
    prefs,
    subtitleStyle,
    launched,
    startPaused,
    recovery: retryRecovery,
    chapters: fromServer.chapters,
    pictures: fromServer.pictures,
  });
  const player = usePartyPlayer(own, playlistItemId);
  close.current = player.close;
  const position = useLatest(() => player.playhead.positionMs);
  React.useEffect(
    () => engine?.stream?.onCorrupt(() => onReload?.(position.current())),
    [engine, onReload, position]
  );
  const { started } = player.state;
  React.useEffect(() => {
    if (started) {
      played.current = true;
      noteStarted(client, item.Id!);
    }
  }, [started, item.Id]);
  const segments = useShownSegments(
    item,
    useSegments(item.Id!).data?.Items,
    player
  );
  const group = React.useMemo(
    () =>
      playlistItemId
        ? {
            queued,
            step: (direction: 'next' | 'previous') =>
              party.request({
                type: direction === 'next' ? 'NextItem' : 'PreviousItem',
                playlistItemId,
              }),
            play: (target: BaseItemDto, playlist?: string) =>
              void playForParty(target, null, 0, playlist),
          }
        : undefined,
    [playlistItemId, playForParty, queued]
  );
  const next = useUpNextPrompt({
    item,
    source,
    player,
    segments,
    onBack: stop,
    group,
    playlist,
  });
  connect(next);
  const switchVersion = useSwitchVersion(item, source, player, next.playlist);
  const together = () =>
    openPartySheet(
      inParty
        ? {}
        : {
            play: {
              title: fullTitle(item),
              run: () => {
                own.setPaused(true);
                return playForParty(
                  item,
                  source,
                  own.playhead.positionMs,
                  next.playlist
                );
              },
            },
          }
    );
  const queue = useQueue(item, next.playlist);
  const controls = useShowTrackPicks(player, item, source);
  // Here rather than in a view, so it skips in picture-in-picture too.
  const skipping = useSegmentSkip({
    items: segments,
    player: controls,
    offeringNext: !!next.element,
  });
  useReporting(player, { item, source, playSessionId }, diagnosticsEnabled);
  const act = useNowPlaying(item, player, {
    onStop: stop,
    onNext: next.next ? next.playNext : undefined,
    onPrevious: next.previous ? next.playPrevious : undefined,
  });
  useRemotePlayer(controls, item, source, act, queue);
  useKeepAwake(player, !hostPlayer);
  const launchedName = launched?.name ?? '';
  const failure = player.state.error ?? '';
  const pip = useAppPip();
  const covered =
    !pip &&
    ((!player.state.started && !player.state.pausedFrameReady) || !!launched);
  React.useLayoutEffect(() => onCovered(covered), [covered, onCovered]);
  return (
    <PlayerSurface
      video={hostPlayer ? undefined : video}
      player={player}
      controls={controls}
      item={item}
      source={source}
      mini={mini}
      needsPage={!!failure || next.asking || !!launched}
      skipping={skipping}
      onClose={stop}
    >
      {(shownControls) => (
        <>
          {launched && (
            <p
              data-ui="player-external"
              className="pointer-events-none fixed inset-x-0 top-1/4 text-center text-lg font-medium text-white/80"
            >
              <Trans>Playing in {launchedName}</Trans>
            </p>
          )}
          {player.state.startupSlow &&
            !player.state.started &&
            !player.state.error && (
              <div className="fixed inset-x-0 top-1/3 z-20 flex flex-col items-center gap-3 px-4 text-center text-white">
                <p role="status" className="rounded bg-black/80 px-3 py-2">
                  <Trans>
                    This source is taking longer to start. You can keep waiting
                    or choose another version.
                  </Trans>
                </p>
                <Button
                  intent="white"
                  className="rounded-full"
                  onClick={switchVersion}
                >
                  <Trans>Other versions</Trans>
                </Button>
              </div>
            )}
          {player.state.error ? (
            <Failure
              itemId={item.Id!}
              item={item}
              source={source}
              message={t`Playback failed: ${failure}`}
              onVersions={switchVersion}
              retry={player.retry}
              zap={zap}
            />
          ) : (
            <>
              {!next.asking && (
                <PlayerControls
                  item={item}
                  player={shownControls}
                  skipping={skipping}
                  onBack={back}
                  onMinimise={minimise}
                  offeringNext={!!next.element}
                  onVersions={switchVersion}
                  onPrevious={next.previous ? next.playPrevious : undefined}
                  onNext={next.next ? next.playNext : undefined}
                  onEpisode={next.playEpisode}
                  loadingEpisode={next.loading}
                  steps={next.listed ? 'playlist' : undefined}
                  playlist={
                    next.playlist
                      ? { id: next.playlist, onPlay: next.playEntry }
                      : undefined
                  }
                  onParty={together}
                  onRemote={
                    !mini &&
                    !local?.local &&
                    !youTube &&
                    !launched &&
                    !source.IsInfiniteStream &&
                    !!item.Id &&
                    (item.Type === 'Movie' || item.Type === 'Episode')
                      ? () =>
                          openRemote({
                            play: { item, startMs: player.playhead.positionMs },
                          })
                      : undefined
                  }
                  quality={
                    convertible
                      ? {
                          value: quality,
                          select: (bitrate) =>
                            onQuality(bitrate, {
                              positionMs: player.playhead.positionMs,
                              paused: player.state.paused,
                              previouslyPlayed: played.current,
                              recovery: player.recoveryPreferences?.(),
                            }),
                        }
                      : undefined
                  }
                  live={!!source.IsInfiniteStream}
                />
              )}
              {inParty && <PartyLayer />}
              {next.element}
            </>
          )}
        </>
      )}
    </PlayerSurface>
  );
}

interface PlayerSurfaceProps {
  /** The page's own video, where the host has no player of its own. */
  video?: React.RefObject<HTMLVideoElement | null>;
  player: PlayerController;
  /** What the small windows' controls drive. */
  controls: PlayerController;
  item: BaseItemDto;
  source: SourceInfo;
  mini: boolean;
  /** Something on the page that the small windows can't show. */
  needsPage: boolean;
  skipping?: SegmentSkip;
  onClose(): void;
  /** The full page's parts, given the controls whose picture-in-picture opens the player's window. */
  children(controls: PlayerController): React.ReactNode;
}

/** Where a player shows: the full page, the mini player, or a picture-in-picture window. */
export function PlayerSurface({
  video,
  player,
  controls,
  item,
  source,
  mini,
  needsPage,
  skipping,
  onClose,
  children,
}: PlayerSurfaceProps) {
  const [subtitleStyle] = useSetting(settings.subtitle.style);
  const [fit] = useSetting(settings.video.fit);
  const live = !!source.IsInfiniteStream;
  const pip = useAppPip();
  useFullWindowFor(needsPage);
  const [place, setPlace] = React.useState<MiniVideoPlace | null>(null);
  React.useEffect(() => {
    if (mini) leaveFullscreen();
  }, [mini]);

  const [pipWindow] = useSetting(settings.player.pictureInPicture);
  const windowed = !!video && canUseDocumentPip() && pipWindow === 'player';
  const pageWindow = useDocumentPip();
  const inWindow = windowed ? pageWindow : null;
  React.useEffect(() => {
    if (needsPage || !windowed) closeDocumentPip();
  }, [needsPage, windowed]);
  const [frameHost] = React.useState(() => {
    const host = document.createElement('div');
    host.className = 'contents';
    return host;
  });
  const slot = React.useRef<HTMLDivElement>(null);
  React.useLayoutEffect(() => {
    (inWindow?.document.body ?? slot.current)?.prepend(frameHost);
  }, [inWindow, frameHost]);
  React.useEffect(() => {
    const leave = onDocumentPipLeave(() => slot.current?.append(frameHost));
    return () => {
      leave();
      frameHost.remove();
    };
  }, [frameHost]);
  const followWindow = useLatest(controls.setPictureInPicture);
  React.useEffect(() => {
    followWindow.current?.(!!inWindow);
  }, [inWindow, followWindow]);
  const shownControls: PlayerController = windowed
    ? {
        ...controls,
        togglePictureInPicture: () =>
          inWindow
            ? closeDocumentPip()
            : void openDocumentPip(windowSize(source)),
        // The window's controls lift the subtitles instead.
        liftSubtitles: inWindow ? undefined : controls.liftSubtitles,
      }
    : controls;
  const elsewhere = !!inWindow || !!player.state.pictureInPicture;
  const { error } = player.state;

  if (pip)
    return (
      <div data-page="player" className="fixed inset-0">
        {/* Android draws its own controls over the small window. */}
        {currentHost().name === 'desktop' && (
          <PictureInPicture
            player={controls}
            skipping={skipping}
            live={live}
            onClose={onClose}
            onLeave={leaveAppPip}
            onDrag={() => appBridge()?.send({ type: 'window-drag' })}
          />
        )}
      </div>
    );
  // The same element either way, as a new video would start the file again.
  return (
    <div data-page="player" className={mini ? 'contents' : 'fixed inset-0'}>
      {video && (
        <>
          <div ref={slot} className="contents" />
          {createPortal(
            <>
              <style>{cueCss(subtitleStyle)}</style>
              {/* The engine's canvas and the subtitle layers sit here with the video, and move with it. */}
              <div
                data-ui="video-frame"
                className={cn(
                  '[container-type:size]',
                  // Over the mini player's card, which comes after it.
                  mini && !inWindow
                    ? 'pointer-events-none fixed left-0 top-0 z-[41] h-full w-full overflow-hidden'
                    : 'absolute inset-0 isolate',
                  player.state.pictureInPicture && 'invisible'
                )}
                style={mini && place && !inWindow ? place : undefined}
              >
                <video
                  ref={video}
                  data-ui="video"
                  className={cn(
                    'h-full w-full bg-black transition-opacity duration-700 ease-out',
                    mini || inWindow ? 'object-contain' : OBJECT_FIT[fit],
                    !player.state.started &&
                      !player.state.pausedFrameReady &&
                      'opacity-0'
                  )}
                  autoPlay
                  playsInline
                />
                <PageSubtitle
                  framed
                  text={player.subtitleText}
                  style={subtitleStyle}
                  lift={mini ? undefined : player.subtitleLift}
                />
              </div>
            </>,
            frameHost
          )}
        </>
      )}
      {inWindow &&
        createPortal(
          <PictureInPicture
            player={controls}
            skipping={skipping}
            live={live}
            onClose={onClose}
            onLeave={closeDocumentPip}
          />,
          inWindow.document.body
        )}
      {mini && (
        <MiniPlayer
          item={item}
          player={player}
          error={error || undefined}
          onVideoPlace={video ? setPlace : undefined}
        />
      )}
      {!mini && (
        <>
          {!video && (
            <PageSubtitle
              text={player.subtitleText}
              style={subtitleStyle}
              lift={player.subtitleLift}
            />
          )}
          {player.stats && <PlayerStats rows={player.stats.rows} />}
          {elsewhere && (
            <p
              data-ui="player-elsewhere"
              className="pointer-events-none fixed inset-x-0 top-1/4 text-center text-lg font-medium text-white/80"
            >
              <Trans>Playing in picture-in-picture</Trans>
            </p>
          )}
          {children(shownControls)}
        </>
      )}
    </div>
  );
}

function PageSubtitle({
  text,
  lift,
  ...props
}: { text: Live<string | undefined>; lift?: Live<number> } & Omit<
  React.ComponentProps<typeof SubtitleText>,
  'text' | 'lift'
>) {
  const line = useLive(text);
  const shownLift = useLive(lift) ?? 0;
  return line ? <SubtitleText text={line} lift={shownLift} {...props} /> : null;
}

function PlayerStats({ rows }: { rows: Live<StatsRow[] | undefined> }) {
  const shown = useLive(rows);
  if (!shown?.length) return null;
  return (
    <dl
      data-ui="player-stats"
      className="pointer-events-none fixed start-[calc(1rem+env(safe-area-inset-left))] top-[calc(4.5rem+env(safe-area-inset-top))] grid max-w-[calc(100vw-2rem)] grid-cols-[auto_1fr] gap-x-3 rounded-lg bg-black/60 px-3 py-2 font-mono text-xs leading-relaxed text-white/90"
    >
      {shown.map(({ label, value }, i) => (
        <React.Fragment key={i}>
          <dt className="text-white/60">{label}</dt>
          <dd>{value}</dd>
        </React.Fragment>
      ))}
    </dl>
  );
}
