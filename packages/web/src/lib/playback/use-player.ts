import type { BrowserStartupReport } from './startup-diagnostic.js';
import { t } from '@lingui/core/macro';
import React from 'react';
import type { JellyfinClient } from '@/lib/jellyfin/client';
import { withDirectMediaAccess } from '@/lib/jellyfin/direct-media-access';
import { clock } from '@/lib/format';
import { settings, useSetting } from '@/lib/settings';
import { storage } from '@/lib/storage';
import { parseSubtitle, plainLines } from '@/lib/subtitles/cues';
import { savedSubtitleDelay } from '@/lib/subtitles/delay';
import { subtitleUrl, textSubtitles } from '@/lib/subtitles/tracks';
import { SUBTITLE_LIFT_MS, subtitleHeight } from '@/lib/subtitles/style';
import type { MediaStream } from '@/lib/jellyfin/types';
import { appLog } from '@/lib/hosts/shell/bridge';
import { streamRows } from '@/lib/streams';
import { useLatest } from '@/hooks/use-latest';
import type { Chapter } from './chapters';
import { useFailover } from './failover';
import { captureRecovery, recoveredTrack } from './recovery-preferences';
import type { RecoveryPreferences } from './recovery-preferences';
import {
  OPENING_HARD_LIMIT_MS,
  canDispatchOpening,
  createStalledReopenBudget,
  openingTimeLeft,
  shouldReopenStalledSource,
} from './progress-watchdog';
import { createAutomaticTerminalFailover } from './automatic-terminal-failover';
import {
  canRetryNamedStartup,
  canRenewRunningSource,
} from './named-startup-retry';
import { useLiveRecovery } from './live-recovery';
import {
  initialState,
  storedVolume,
  trackLabel,
  trackRow,
  VOLUME_KEY,
  type PlayerController,
  type PlayerOptions,
  type PlayerState,
  type Track,
} from './controller';
import type {
  EngineEvent,
  EngineFactory,
  EngineFile,
  EngineTrack,
  PlayerEngine,
  ServerSubtitle,
  StatsRow,
} from './engine';
import { usePlayheadWriter } from './playhead';
import { thumbnailFeed } from './thumbnails';
import { chooseTracks, serverFacts, trackFacts } from './track-picks';
import { createLive } from '@/lib/live-value';
import { copyOf, shownSubtitle, useSubtitleTiming } from './subtitle-timing';

/** An end of file this far before the duration is a stream that gave out, not the end. */
const EARLY_END_MS = 30_000;

/** Late enough after the start that reading the file's index for thumbnails doesn't slow it. */
const THUMBNAIL_INDEX_MS = 5_000;

/** How long subtitles stay at a newly picked height while the controls show. */
const PLACING_MS = 3_000;

function serverSubtitles(
  client: JellyfinClient,
  streams: MediaStream[],
  ownSubtitles: boolean,
  urlOf?: (stream: MediaStream) => string | null
): ServerSubtitle[] {
  return streams
    .filter((s) => !ownSubtitles || s.IsExternal)
    .flatMap((stream, i) => {
      const url = urlOf ? urlOf(stream) : subtitleUrl(client, stream);
      const assUrl =
        !urlOf && stream.Codec === 'ass'
          ? subtitleUrl(client, stream, { original: true })
          : null;
      return url
        ? [
            {
              id: `server:${stream.Index}`,
              url,
              label: trackLabel(stream, i + 1),
              lang: stream.Language ?? undefined,
              stream,
              ...(assUrl && { assUrl }),
            },
          ]
        : [];
    });
}

const asTrack = (track: EngineTrack): Track => ({
  id: track.id,
  lang: track.lang,
  ...trackRow(track, track.type, track.label),
});

const serverTrack = (s: ServerSubtitle): Track => ({
  id: s.id,
  lang: s.lang,
  ...trackRow(
    {
      lang: s.stream.Language,
      title: s.stream.Title,
      forced: s.stream.IsForced,
      hearingImpaired: s.stream.IsHearingImpaired,
    },
    'subtitle',
    s.label
  ),
});

const STATS_MS = 1000;
const STREAM_PAGE = 'stream';

/**
 * One set of controls over an engine, with what every player shares. Each of
 * `engines` plays what the one before it calls unplayable.
 */
export function usePlayer(
  engines: readonly EngineFactory[],
  opts: PlayerOptions
): PlayerController {
  const { client, source, startMs, url } = opts;
  const latest = useLatest(opts);
  const handle = React.useRef<(event: EngineEvent) => void>(() => {});
  const [chain] = React.useState(() => engines);
  const make = (index: number) => {
    const made: PlayerEngine = chain[index](
      (event) => {
        if (active.current === made) handle.current(event);
      },
      { launched: latest.current.launched }
    );
    return made;
  };
  const [engine, setEngine] = React.useState(() => make(0));
  const active = React.useRef(engine);
  const engineAt = React.useRef(0);
  const inPip = React.useRef(false);
  const use = (at: number) => {
    const made = make(at);
    active.current = made;
    engineAt.current = at;
    setEngine(made);
    if (inPip.current) made.setPictureInPicture?.(true);
    return made;
  };
  const recovering = React.useRef<RecoveryPreferences | undefined>(
    opts.recovery
  );
  const [state, setState] = React.useState<PlayerState>(() => ({
    ...initialState(source),
    ...(opts.muted !== undefined && { muted: opts.muted }),
    subtitleDelayMs: savedSubtitleDelay(source.Id, null)?.ms ?? 0,
  }));
  // Engines report several things in one go, before the page draws again.
  const live = React.useRef({ ...state, tracks: [] as EngineTrack[] });
  const patch = React.useCallback((next: Partial<PlayerState>) => {
    // Hosts report unchanged state with every position.
    const current = live.current;
    const keys = Object.keys(next) as (keyof PlayerState)[];
    if (keys.every((k) => Object.is(current[k], next[k]))) return;
    live.current = { ...current, ...next };
    setState((s) => ({ ...s, ...next }));
  }, []);
  const playhead = usePlayheadWriter(startMs);
  const hasStarted = React.useRef(false);
  const firstOpeningUntil = React.useRef<number | undefined>(undefined);
  const manualOpening = React.useRef(false);
  const startManualOpening = () => {
    firstOpeningUntil.current = undefined;
    manualOpening.current = true;
  };
  const [automaticTerminal] = React.useState(createAutomaticTerminalFailover);
  const [namedStartup] = React.useState(() =>
    createAutomaticTerminalFailover(8_000)
  );
  const pausedIntent = React.useRef(!!opts.startPaused);
  const requestedPosition = React.useRef(startMs);
  const interaction = React.useRef(0);
  const manualSubtitle = React.useRef(opts.recovery?.subtitle === null);
  React.useEffect(
    () => () => {
      automaticTerminal.cancel();
      namedStartup.cancel();
    },
    [automaticTerminal, namedStartup]
  );
  const [tracks, setTracks] = React.useState<EngineTrack[]>([]);
  const [chapters, setChapters] = React.useState<Chapter[]>();
  const [subtitleText] = React.useState(() =>
    createLive<string | undefined>(undefined)
  );
  const [thumbnails, setThumbnails] =
    React.useState<ReturnType<typeof thumbnailFeed>>();
  const [statsPage, setStatsPage] = React.useState<string | null>(null);
  const [statsRows] = React.useState(() =>
    createLive<StatsRow[] | undefined>(undefined)
  );
  const [retry, setRetry] = React.useState<PlayerController['retry']>();
  const [lift] = React.useState(() => createLive(0));
  const [shownLift] = React.useState(() => createLive(0));
  const [savedFit] = useSetting(settings.video.fit);
  const fit = opts.fit ?? savedFit;
  const { laterSubtitles } = opts;
  const servers = React.useMemo(
    () =>
      serverSubtitles(
        client,
        [...textSubtitles(source), ...(laterSubtitles ?? [])],
        !!engine.ownSubtitles,
        opts.subtitleUrl
      ),
    [client, source, laterSubtitles, engine, opts.subtitleUrl]
  );
  const latestServers = useLatest(servers);
  const fileFor = (from: number): EngineFile => ({
    url,
    headers: opts.headers,
    startMs: from,
    monitorProgress: opts.monitorProgress,
    recoverOpening:
      !!opts.onPersistentStall && settings.failover.enabled.read(),
    paused: opts.startPaused,
    recovery: opts.recovery,
    item: opts.item,
    source,
    prefs: opts.prefs,
    subtitles: servers,
    subtitleDelayMs: live.current.subtitleDelayMs,
    volume: engine.ownVolume
      ? null
      : {
          ...storedVolume(Infinity),
          ...(latest.current.muted !== undefined && {
            muted: latest.current.muted,
          }),
        },
  });
  const restart = () => {
    setRetry(undefined);
    patch({
      error: null,
      started: false,
      pausedFrameReady: false,
      loaded: false,
      waiting: true,
    });
  };
  const latestFile = useLatest(fileFor);
  const startupReport = React.useRef<BrowserStartupReport>(undefined);
  type Phase = 'opening' | 'playing';
  type Outcome = 'reopen' | 'next' | 'progress' | 'exhausted' | 'cancelled';
  const incident = React.useRef<
    { receipt: BrowserStartupReport; phase: Phase; id: number } | undefined
  >(undefined);
  const endIncident = (outcome: Outcome, expected = incident.current) => {
    if (!expected || expected !== incident.current) return;
    incident.current = undefined;
    expected.receipt.recovery(expected.phase, outcome, expected.id);
  };
  const startIncident = (opening: boolean) => {
    const receipt = startupReport.current;
    if (!receipt || !latest.current.onPersistentStall) return;
    const phase = opening ? 'opening' : 'playing';
    if (incident.current?.phase !== phase) endIncident('cancelled');
    if (!incident.current) {
      const id = receipt.recovery(phase, 'stalled');
      if (id === undefined) return;
      incident.current = { receipt, phase, id };
    }
    const accepted = incident.current;
    return () => incident.current === accepted;
  };
  const openGeneration = React.useRef(0);
  const mediaAccessBlocked = React.useRef(false);
  const openingRetired = React.useRef(false);
  const openingDeadline = React.useRef<
    | {
        until: number | undefined;
        timer?: ReturnType<typeof setTimeout>;
        expire(): void;
        reopening?: ReturnType<typeof createStalledReopenBudget>;
        dispatched?: boolean;
        setPaused?(paused: boolean): void;
        detach?(): void;
      }
    | undefined
  >(undefined);
  const clearOpeningDeadline = () => {
    if (openingDeadline.current) {
      clearTimeout(openingDeadline.current.timer);
      openingDeadline.current.detach?.();
    }
    openingDeadline.current = undefined;
  };
  const openSource = (
    renderer: PlayerEngine,
    file: EngineFile,
    afterLoad?: () => void,
    prepare?: () => EngineFile | undefined,
    reopening?: ReturnType<typeof createStalledReopenBudget>
  ) => {
    const generation = ++openGeneration.current;
    const current = () =>
      openGeneration.current === generation && active.current === renderer;
    clearOpeningDeadline();
    openingRetired.current = false;
    mediaAccessBlocked.current = false;
    patch({ startupSlow: false, reopeningSource: false });
    const limit = hasStarted.current
      ? undefined
      : Math.min(
          latest.current.automaticStartupUntilMs ?? Infinity,
          latest.current.continuedOpeningUntilMs ?? Infinity
        );
    const monitorOpening =
      !manualOpening.current &&
      (!!file.recoverOpening || Number.isFinite(limit));
    if (monitorOpening || reopening) {
      const now = performance.now();
      const localUntil = file.recoverOpening
        ? now + OPENING_HARD_LIMIT_MS
        : Infinity;
      const until = hasStarted.current
        ? localUntil
        : (firstOpeningUntil.current ??= Math.min(
            localUntil,
            limit ?? Infinity
          ));
      const expire = () => {
        const cap = openingDeadline.current;
        if (!current() || cap?.expire !== expire || cap.until === undefined)
          return;
        clearOpeningDeadline();
        const evaluated = ++openGeneration.current;
        const action = interaction.current;
        const at = requestedPosition.current;
        const callback = () =>
          openGeneration.current === evaluated &&
          interaction.current === action;
        openingRetired.current = true;
        automaticTerminal.cancel();
        namedStartup.cancel();
        // Stop this exact renderer and revoke its managed lease before an
        // alternate lookup. No late frame can override the terminal ruling.
        renderer.close();
        patch({
          waiting: false,
          reconnecting: false,
          startupSlow: false,
          reopeningSource: false,
        });
        failover.openingExpired(
          at,
          !pausedIntent.current &&
            !manualOpening.current &&
            cap.reopening?.userPositionMs === undefined &&
            document.visibilityState === 'visible',
          callback
        );
      };
      const cap: NonNullable<typeof openingDeadline.current> = {
        until: reopening ? reopening.until() : until,
        expire,
        reopening,
      };
      const schedule = () => {
        clearTimeout(cap.timer);
        if (cap.until !== undefined)
          cap.timer = setTimeout(expire, Math.ceil(openingTimeLeft(cap.until)));
      };
      if (reopening) {
        // A background tab may throttle the progress samples needed to prove
        // recovery, including when video is in picture-in-picture.
        cap.setPaused = (paused) => {
          reopening.setPaused(
            paused || document.visibilityState !== 'visible',
            performance.now()
          );
          cap.until = reopening.until();
          schedule();
        };
        const visibility = () => cap.setPaused?.(pausedIntent.current);
        document.addEventListener('visibilitychange', visibility);
        cap.detach = () =>
          document.removeEventListener('visibilitychange', visibility);
        visibility();
      }
      openingDeadline.current = cap;
      if (!canDispatchOpening(cap.until)) return expire();
      schedule();
    }
    withDirectMediaAccess(
      latest.current.client,
      file.url,
      () => {
        if (!current()) return;
        const cap = openingDeadline.current;
        if (cap && !canDispatchOpening(cap.until)) return cap.expire();
        const ready =
          cap?.reopening?.userPositionMs !== undefined &&
          !cap.dispatched &&
          prepare
            ? undefined
            : prepare
              ? prepare()
              : file;
        if (!ready) {
          clearOpeningDeadline();
          return;
        }
        if (cap && !canDispatchOpening(cap.until)) return cap.expire();
        endIncident('cancelled');
        startupReport.current?.closed();
        startupReport.current = latest.current.startDiagnostics?.();
        if (cap?.reopening) {
          cap.dispatched = true;
          patch({ reopeningSource: true });
        }
        renderer.load({
          ...ready,
          ...(reopening &&
            !prepare && {
              startMs: reopening.userPositionMs ?? ready.startMs,
              paused: pausedIntent.current,
            }),
          recoverOpening: manualOpening.current ? false : ready.recoverOpening,
          // The player owns the pausable reopen deadline, including time
          // spent before a converted stream reaches the browser renderer.
          openingUntilMs: reopening ? undefined : cap?.until,
          ...(reopening && {
            confirmReopened: () => {
              if (!current()) return false;
              const held = openingDeadline.current;
              if (held?.reopening === reopening) {
                if (!canDispatchOpening(held.until)) {
                  held.expire();
                  return false;
                }
                clearOpeningDeadline();
              }
              return true;
            },
          }),
          ...(manualOpening.current && { manualRetry: true as const }),
        });
        afterLoad?.();
      },
      (failure) => {
        if (!current()) return;
        const cap = openingDeadline.current;
        if (cap && !canDispatchOpening(cap.until)) return cap.expire();
        clearOpeningDeadline();
        endIncident('cancelled');
        mediaAccessBlocked.current = true;
        automaticTerminal.cancel();
        namedStartup.cancel();
        patch({
          waiting: false,
          reconnecting: false,
          reopeningSource: false,
          error:
            failure === 'signed-out'
              ? t`Sign out and sign in again to play this video.`
              : failure === 'forbidden'
                ? t`The server denied access to this video. Try another account or contact the server administrator.`
                : t`Could not verify access to this video. Check your connection and try again.`,
        });
        // These are access failures, not evidence that the media source is bad.
        setRetry(
          failure === 'unavailable'
            ? {
                label: t`Try again`,
                run: () => {
                  if (!current()) return;
                  startManualOpening();
                  restart();
                  openSource(renderer, file, afterLoad);
                },
              }
            : undefined
        );
      }
    );
  };

  const setAudio = (id: string) => {
    engine.setAudio(id);
    patch({ audio: id });
  };
  const setSubtitle = (id: string | null) => {
    engine.setSubtitle(
      copyOf(live.current.tracks, timing.retimed, id)?.id ?? id
    );
    patch({ subtitle: id });
  };
  const setVolume = (volume: number, muted = volume === 0) => {
    engine.setVolume(volume, muted);
    if (!engine.ownVolume) storage.set(VOLUME_KEY, { volume, muted });
    patch({ volume, muted });
  };
  // Reopening keeps the last picture and the controls up, unlike a restart.
  const reopen = () => {
    if (mediaAccessBlocked.current) return;
    setRetry(undefined);
    patch({ error: null, waiting: true });
    openSource(engine, { ...latestFile.current(0), paused: false });
  };
  const liveSource = !!source.IsInfiniteStream;
  const recovery = useLiveRecovery(liveSource, url, state, {
    reopen,
    active: () => !pausedIntent.current && !mediaAccessBlocked.current,
    automatic: () => settings.failover.enabled.read(),
    failed: async (error, retry) => {
      const generation = openGeneration.current;
      const action = interaction.current;
      const guard = () =>
        !mediaAccessBlocked.current &&
        !pausedIntent.current &&
        openGeneration.current === generation &&
        interaction.current === action;
      if (
        !guard() ||
        (settings.failover.enabled.read() &&
          (await latest.current.onLiveFailed?.(guard, snapshotRecovery())))
      )
        return;
      if (!guard()) return;
      patch({
        waiting: false,
        error:
          error ??
          t({
            comment: 'Follows "Playback failed:"',
            message: 'the live stream stopped',
          }),
      });
      setRetry(retry && { label: t`Try again`, run: retry });
    },
    showNotice: (shown) =>
      patch({ reconnecting: shown && !mediaAccessBlocked.current }),
    positionMs: () => playhead.positionMs,
  });

  const settingsPick = React.useRef<string | null>(null);
  const pickTracks = (subtitleOnly = false) => {
    const { tracks, audio, subtitle } = live.current;
    const shown = shownSubtitle(tracks, subtitle, timing.retimed);
    const picks = chooseTracks(
      tracks,
      latestServers.current,
      { audio, subtitle: shown },
      latest.current.prefs,
      latest.current.source,
      !!engine.picksTracks
    );
    if (!subtitleOnly && picks.audio && picks.audio !== audio)
      setAudio(picks.audio);
    if (picks.subtitle !== shown) setSubtitle(picks.subtitle);
    settingsPick.current = picks.subtitle;
  };
  // The settings may want one found later, unless the user picked another.
  const addLater = useLatest(() => {
    active.current.setSubtitles(servers);
    const { loaded, tracks, subtitle } = live.current;
    const shown = shownSubtitle(tracks, subtitle, timing.retimed);
    if (loaded && recovering.current?.subtitle !== undefined)
      restoreRecovery(true);
    else if (
      loaded &&
      !manualSubtitle.current &&
      shown === settingsPick.current
    )
      pickTracks(true);
  });
  React.useEffect(() => {
    if (laterSubtitles?.length) addLater.current();
  }, [laterSubtitles, addLater]);

  const snapshotRecovery = () =>
    captureRecovery(
      // Native resources can reset their reported rate when replacing their
      // media. The last chosen recovery rate survives that transient reset.
      recovering.current?.rate ?? live.current.rate,
      live.current.audio,
      live.current.subtitle === null && !manualSubtitle.current
        ? undefined
        : shownSubtitle(
            live.current.tracks,
            live.current.subtitle,
            timing.retimed
          ),
      live.current.tracks,
      latestServers.current
    );
  const restoreRecovery = (subtitleOnly = false) => {
    const saved = recovering.current;
    if (!saved) return;
    const tracks = live.current.tracks;
    if (!subtitleOnly) {
      const audio = recoveredTrack(
        saved.audio,
        'audio',
        tracks,
        latestServers.current,
        saved.crossSource
      );
      if (audio !== undefined) setAudio(audio);
    }
    const subtitle =
      saved.subtitle === null
        ? null
        : recoveredTrack(
            saved.subtitle,
            'subtitle',
            tracks,
            latestServers.current,
            saved.crossSource
          );
    if (subtitle !== undefined) setSubtitle(subtitle);
  };
  const stillStalled = (at: number) =>
    !mediaAccessBlocked.current &&
    !pausedIntent.current &&
    !live.current.paused &&
    !live.current.error &&
    live.current.started &&
    document.visibilityState === 'visible' &&
    Math.abs(playhead.positionMs - at) < 250;
  const failover = useFailover(
    !liveSource,
    startMs,
    state,
    {
      positionMs: () => playhead.positionMs,
      owner: () => {
        const generation = openGeneration.current;
        const action = interaction.current;
        return () =>
          openGeneration.current === generation &&
          interaction.current === action;
      },
      observed: startIncident,
      load: (at, stall) => {
        if (stall === 'manual') startManualOpening();
        if (!stall) {
          requestedPosition.current = at;
          restart();
          return openSource(engine, latestFile.current(at), undefined, () => {
            recovering.current = snapshotRecovery();
            return {
              ...latestFile.current(requestedPosition.current),
              paused: pausedIntent.current,
              recovery: recovering.current,
            };
          });
        }
        requestedPosition.current = at;
        const observed = incident.current;
        const renderer = active.current;
        const reopening =
          hasStarted.current &&
          latest.current.monitorProgress &&
          renderer.monitorsProgress
            ? createStalledReopenBudget(performance.now(), pausedIntent.current)
            : undefined;
        let rate = 1;
        openSource(
          renderer,
          latestFile.current(at),
          () => {
            if (rate !== 1) renderer.setRate?.(rate);
          },
          () => {
            const now = live.current;
            const paused = pausedIntent.current || now.paused;
            if (
              stall === 'automatic' &&
              !shouldReopenStalledSource(
                at,
                requestedPosition.current,
                playhead.positionMs,
                paused
              )
            )
              return;
            if (stall === 'automatic' && observed)
              endIncident('reopen', observed);
            recovering.current = snapshotRecovery();
            rate = recovering.current.rate;
            restart();
            return {
              ...latestFile.current(requestedPosition.current),
              paused,
              recovery: recovering.current,
            };
          },
          reopening
        );
      },
      failed: (error, retry) => {
        if (mediaAccessBlocked.current) return;
        endIncident('exhausted');
        patch({ error, reopeningSource: false });
        setRetry({
          label: retry.label,
          run: () => {
            startManualOpening();
            restart();
            retry.run();
          },
        });
      },
      cleared: () => {
        if (mediaAccessBlocked.current) return;
        patch({ error: null });
        setRetry(undefined);
      },
      next: (at) => {
        if (manualOpening.current) return Promise.resolve(false);
        const generation = openGeneration.current;
        const action = interaction.current;
        const guard = () =>
          !mediaAccessBlocked.current &&
          openGeneration.current === generation &&
          interaction.current === action;
        return (
          latest.current.onFailover?.(
            at,
            live.current.started
              ? snapshotRecovery()
              : (recovering.current ?? snapshotRecovery()),
            pausedIntent.current,
            live.current.durationMs,
            guard
          ) ?? Promise.resolve(false)
        );
      },
      stillStalled,
      stalledNext: opts.onPersistentStall
        ? (at, signal, lookupUntil, opening) => {
            const observed = incident.current;
            const requested = requestedPosition.current;
            const generation = openGeneration.current;
            const guard = () =>
              (opening
                ? opening() &&
                  !pausedIntent.current &&
                  !mediaAccessBlocked.current
                : stillStalled(at)) &&
              !!latest.current.onPersistentStall &&
              !signal.aborted &&
              requestedPosition.current === requested &&
              openGeneration.current === generation &&
              settings.failover.enabled.read();
            return guard()
              ? (latest.current.onPersistentStall?.(
                  at,
                  live.current.durationMs,
                  signal,
                  lookupUntil,
                  guard,
                  opening
                    ? (recovering.current ?? snapshotRecovery())
                    : snapshotRecovery(),
                  () => {
                    if (observed) endIncident('next', observed);
                  }
                ) ?? Promise.resolve(false))
              : Promise.resolve(false);
          }
        : undefined,
    },
    !!opts.monitorProgress && !!engine.monitorsProgress
  );

  const retryNamedStartup = (
    event: Extract<EngineEvent, { type: 'failed' | 'unplayable' }>,
    onDecline: () => void
  ) => {
    const running = hasStarted.current;
    const previouslyPlayed = running || !!latest.current.previouslyPlayed;
    if (
      !latest.current.onNamedStartupRetry ||
      manualOpening.current ||
      liveSource ||
      mediaAccessBlocked.current ||
      !settings.failover.enabled.read() ||
      (running &&
        (!Number.isFinite(live.current.durationMs) ||
          live.current.durationMs <= 0)) ||
      !(running
        ? canRenewRunningSource(event.diagnostic)
        : canRetryNamedStartup(event.diagnostic))
    )
      return false;
    if (running) requestedPosition.current = playhead.positionMs;
    const openingUntil = running ? undefined : openingDeadline.current?.until;
    const opening =
      openingUntil !== undefined && Number.isFinite(openingUntil)
        ? {
            until: openingUntil,
            recoverOpening: !!latest.current.onPersistentStall,
          }
        : undefined;
    return namedStartup.offer({
      allowed: true,
      positionMs: requestedPosition.current,
      next: latest.current.onNamedStartupRetry
        ? (at, signal) =>
            latest.current.onNamedStartupRetry!(at, signal, () => ({
              positionMs: requestedPosition.current,
              paused: pausedIntent.current,
              running,
              previouslyPlayed,
              opening,
              recovery: running ? snapshotRecovery() : latest.current.recovery,
            }))
        : undefined,
      onDecline,
    });
  };

  handle.current = (event) => {
    if (
      (mediaAccessBlocked.current || openingRetired.current) &&
      event.type !== 'closed'
    )
      return;
    switch (event.type) {
      case 'autoplay-blocked':
        pausedIntent.current = true;
        openingDeadline.current?.setPaused?.(true);
        endIncident('cancelled');
        automaticTerminal.cancel();
        failover.cancelObserved();
        return;
      case 'startup-delay':
        startupReport.current?.delayed();
        return patch({ startupSlow: true });
      case 'startup-fallback':
        startupReport.current?.fallback(event.diagnostic);
        return;
      case 'state': {
        const cap = openingDeadline.current;
        // An old renderer may still report while its replacement is being
        // resolved. Only the new browser renderer can confirm this reopen.
        if (
          cap?.reopening &&
          event.state.started &&
          (!cap.dispatched || active.current.monitorsProgress)
        )
          return;
        // A decoder-ready frame at the intended paused position completes
        // opening without pretending this renderer played.
        if (
          event.state.started ||
          (cap &&
            !cap.reopening &&
            pausedIntent.current &&
            event.state.pausedFrameReady)
        ) {
          if (cap && !canDispatchOpening(cap.until)) return cap.expire();
          clearOpeningDeadline();
          failover.observedRecovery();
          if (event.state.started) {
            hasStarted.current = true;
            manualOpening.current = false;
            startupReport.current?.started();
          }
          patch({ startupSlow: false, reopeningSource: false });
          automaticTerminal.cancel();
          namedStartup.cancel();
        }
        return patch(event.state);
      }
      case 'position':
        // Keep the last position while the replacement's internal seek runs.
        return playhead.set(
          openingDeadline.current?.dispatched
            ? { buffered: event.buffered }
            : event
        );
      case 'tracks':
        live.current.tracks = event.tracks;
        return setTracks(event.tracks);
      case 'chapters':
        return setChapters(event.chapters);
      case 'loaded': {
        patch({ loaded: true });
        pickTracks();
        restoreRecovery();
        return;
      }
      case 'opening-deadline':
        openingDeadline.current?.expire();
        return;
      case 'opening-stalled':
        if (
          latest.current.onPersistentStall &&
          event.valid() &&
          !pausedIntent.current
        )
          failover.observedStall(requestedPosition.current, event.valid);
        return;
      case 'playback-stalled':
        if (
          latest.current.monitorProgress &&
          !openingDeadline.current?.reopening &&
          !pausedIntent.current &&
          !live.current.paused &&
          !live.current.error
        ) {
          if (recovery) recovery.dropped('frozen-clock');
          else failover.observedStall(event.positionMs);
        }
        return;
      case 'audio-decode-unobserved':
        // Only the negotiated browser wrapper may act on this observation.
        return;
      case 'opening-progress':
        if (incident.current?.phase === 'opening') endIncident('progress');
        return;
      case 'opening-load-resumed':
        // Bytes or buffering can withdraw a pending idle decision, but
        // only advancing playback can count as successful recovery.
        if (incident.current?.phase === 'opening') endIncident('cancelled');
        failover.observedRecovery();
        return;
      case 'playback-resumed':
        if (incident.current?.phase === 'playing') endIncident('progress');
        failover.observedRecovery();
        return;
      case 'ended': {
        if (recovery) return recovery.dropped('ended');
        const at = playhead.positionMs;
        if (live.current.durationMs - at <= EARLY_END_MS)
          return latest.current.onEnded();
        const resumeAt = clock(at);
        return failover.failed(
          t({
            comment: 'Follows "Playback failed:"',
            message: 'the stream ended early',
          }),
          {
            label: t`Resume from ${resumeAt}`,
            run: () => openSource(engine, latestFile.current(at)),
          }
        );
      }
      case 'failed': {
        if (event.diagnostic) startupReport.current?.failed(event.diagnostic);
        if (recovery && event.unsupported && !recovery.played)
          return recovery.unsupported(event.error);
        // Another engine's offer comes first for a source that never played here.
        if (recovery && (!event.retry || recovery.played))
          return recovery.dropped(`failed: ${event.error}`);
        const report = startupReport.current;
        const decline = () => {
          clearOpeningDeadline();
          report?.decision(
            settings.failover.enabled.read() && !liveSource
              ? 'normal-failover'
              : 'disabled'
          );
          failover.failed(event.error, event.retry);
        };
        if (!retryNamedStartup(event, decline)) decline();
        return;
      }
      case 'unplayable': {
        if (!chain[engineAt.current + 1]) {
          if (event.diagnostic) startupReport.current?.failed(event.diagnostic);
          if (recovery)
            return hasStarted.current
              ? recovery.dropped('unsupported')
              : recovery.unsupported(event.reason);
          const onDecline = () => {
            if (
              (hasStarted.current && canRenewRunningSource(event.diagnostic)) ||
              (latest.current.onPersistentStall &&
                (hasStarted.current ||
                  latest.current.recovery ||
                  requestedPosition.current > 0))
            )
              failover.failed(event.reason);
            else patch({ error: event.reason });
          };
          const report = startupReport.current;
          const continueFailover = () => {
            clearOpeningDeadline();
            const next = manualOpening.current
              ? undefined
              : latest.current.onAutomaticTerminalUnplayable;
            if (!settings.failover.enabled.read()) report?.decision('disabled');
            else if (hasStarted.current) report?.decision('already-started');
            else if (liveSource || !next) report?.decision('not-eligible');
            if (
              !automaticTerminal.offer({
                allowed:
                  !liveSource &&
                  !hasStarted.current &&
                  settings.failover.enabled.read(),
                positionMs: latest.current.startMs,
                next:
                  next &&
                  ((at, signal) => {
                    const aborted = () =>
                      report?.decision(
                        signal.reason === 'timeout'
                          ? 'lookup-timeout'
                          : 'cancelled'
                      );
                    signal.addEventListener('abort', aborted, { once: true });
                    return next(at, signal, report?.decision).finally(() =>
                      signal.removeEventListener('abort', aborted)
                    );
                  }),
                onDecline,
              })
            )
              onDecline();
          };
          if (!retryNamedStartup(event, continueFailover)) continueFailover();
          return;
        }
        const nextRenderer = () => {
          appLog(
            'info',
            `player: the next engine plays this version: ${event.reason}`
          );
          const now = live.current;
          // A renderer rejected before startup may report its initial zero
          // clock. Only a renderer that played can supersede the requested seek.
          const reopening = openingDeadline.current?.reopening;
          const at =
            reopening?.userPositionMs ??
            (now.started
              ? (event.positionMs ?? playhead.positionMs)
              : requestedPosition.current);
          requestedPosition.current = at;
          if (now.started) recovering.current = snapshotRecovery();
          active.current.close();
          const next = use(engineAt.current + 1);
          const file = latestFile.current(at);
          const saved = recovering.current ?? file.recovery;
          openSource(
            next,
            { ...file, paused: pausedIntent.current, recovery: saved },
            () => {
              if (saved && saved.rate !== 1) next.setRate?.(saved.rate);
            },
            undefined,
            reopening
          );
        };
        if (!hasStarted.current || !retryNamedStartup(event, nextRenderer))
          nextRenderer();
        return;
      }
      case 'advanced':
        return latest.current.onAdvance?.(event.next);
      case 'closed':
        return latest.current.onClosed?.();
      case 'subtitle-text':
        return subtitleText.set(event.text);
    }
  };

  const { subtitleStyle } = opts;
  // A new subtitle height shows where it puts them for a while, under the
  // controls too, which would otherwise keep them above it.
  const position = subtitleStyle?.position;
  const [placing, setPlacing] = React.useState(false);
  const placedAt = React.useRef(position);
  React.useEffect(() => {
    if (position === placedAt.current) return;
    placedAt.current = position;
    setPlacing(true);
    const timer = setTimeout(() => setPlacing(false), PLACING_MS);
    return () => clearTimeout(timer);
  }, [position]);
  // Subtitles slide to a new height, in the controls' time, rather than jump:
  // a new one every frame, which the players move to at once.
  const shownHeight = React.useRef<number | null>(null);
  React.useEffect(() => {
    const set = engine.setStyle;
    let frame = 0;
    const apply = () => {
      const lifted = placing ? 0 : lift.get();
      shownLift.set(lifted);
      if (!set) return;
      const height = subtitleHeight(subtitleStyle, lifted);
      const from = shownHeight.current ?? height;
      cancelAnimationFrame(frame);
      if (
        from === height ||
        matchMedia('(prefers-reduced-motion: reduce)').matches
      ) {
        shownHeight.current = height;
        set({ subtitleStyle, fit, height });
        return;
      }
      const start = performance.now();
      frame = requestAnimationFrame(function step(now) {
        // A busy page runs a frame that began before the effect did.
        const done = Math.min(1, Math.max(0, now - start) / SUBTITLE_LIFT_MS);
        const value = from + (height - from) * (1 - (1 - done) ** 3);
        shownHeight.current = value;
        set({ subtitleStyle, fit, height: value });
        if (done < 1) frame = requestAnimationFrame(step);
      });
    };
    apply();
    const stop = lift.subscribe(apply);
    return () => {
      stop();
      cancelAnimationFrame(frame);
    };
  }, [engine, subtitleStyle, fit, placing, lift, shownLift]);

  // The controls lift the subtitles exactly while they show; hiding, both
  // still move for a while.
  React.useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let shown: boolean | null = null;
    const follow = () => {
      const now = lift.get() > 0;
      if (now === shown) return;
      shown = now;
      clearTimeout(timer);
      if (now) engine.showControls?.(true);
      else
        timer = setTimeout(
          () => engine.showControls?.(false),
          SUBTITLE_LIFT_MS + 100
        );
    };
    follow();
    const stop = lift.subscribe(follow);
    return () => {
      stop();
      clearTimeout(timer);
    };
  }, [engine, lift]);
  React.useEffect(() => () => engine.showControls?.(false), [engine]);

  React.useEffect(() => {
    setRetry(undefined);
    setStatsPage(null);
    timing.clearRetimed();
    if (mediaAccessBlocked.current) restart();
    requestedPosition.current = startMs;
    firstOpeningUntil.current = undefined;
    manualOpening.current = false;
    pausedIntent.current = !!latest.current.startPaused;
    const file = latestFile.current(startMs);
    if (file.volume) patch(file.volume);
    recovering.current = latest.current.recovery;
    manualSubtitle.current = latest.current.recovery?.subtitle === null;
    openSource(engineAt.current ? use(0) : active.current, file);
    return () => {
      ++openGeneration.current;
      clearOpeningDeadline();
      endIncident('cancelled');
      startupReport.current?.closed();
      startupReport.current = undefined;
      active.current.close();
    };
    // Reloading restarts playback, so only a new url or start does it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, startMs]);

  const { muted } = opts;
  const loadedMuted = React.useRef(muted);
  React.useEffect(() => {
    if (muted === undefined || muted === loadedMuted.current) return;
    loadedMuted.current = muted;
    engine.setVolume(live.current.volume, muted);
    patch({ muted });
  }, [engine, muted, patch]);

  const { stream } = opts;
  React.useEffect(() => {
    if (statsPage === STREAM_PAGE && stream) {
      const stop = stream.stats((s) => statsRows.set(streamRows(s)));
      return () => {
        stop();
        statsRows.set(undefined);
      };
    }
    const read = engine.stats?.read;
    if (!statsPage || !read) return;
    let stopped = false;
    const ask = () =>
      read(statsPage).then(
        (rows) => !stopped && statsRows.set(rows),
        () => {}
      );
    void ask();
    const timer = setInterval(ask, STATS_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
      statsRows.set(undefined);
    };
  }, [engine, statsPage, statsRows, stream]);

  const [thumbnailsOn] = useSetting(settings.controls.thumbnails);
  const { pictures } = opts;
  React.useEffect(() => {
    const read = engine.thumbnails;
    // A live stream has no seek bar, and opening it again can take the
    // provider's only connection from the player.
    if (
      (!pictures && !read) ||
      !thumbnailsOn ||
      liveSource ||
      opts.thumbnails === false
    )
      return;
    const feed = thumbnailFeed(
      pictures ??
        ((onThumbnail) =>
          read!({ url, headers: latest.current.headers }, onThumbnail))
    );
    setThumbnails(feed);
    return () => {
      feed.stop();
      setThumbnails(undefined);
    };
  }, [
    engine,
    latest,
    url,
    thumbnailsOn,
    liveSource,
    opts.thumbnails,
    pictures,
  ]);

  React.useEffect(() => {
    if (!thumbnails || !state.started) return;
    const timer = setTimeout(() => thumbnails.prepare(), THUMBNAIL_INDEX_MS);
    return () => clearTimeout(timer);
  }, [thumbnails, state.started]);

  const timing = useSubtitleTiming({
    engine,
    sourceId: source.Id,
    url,
    tracks,
    servers,
    picked: state.subtitle,
    playhead,
    live,
    patch,
  });
  const { shown, retimed } = timing;
  const subtitleTracks = tracks.filter((t) => t.type === 'subtitle');
  const { stats } = engine;
  return {
    state: { ...state, subtitle: shown },
    playhead,
    recoveryPreferences: () =>
      hasStarted.current
        ? snapshotRecovery()
        : (recovering.current ?? snapshotRecovery()),
    audioTracks: tracks.filter((t) => t.type === 'audio').map(asTrack),
    // The file's own, the server's, then any the user added.
    subtitleTracks: [
      ...subtitleTracks
        .filter((t) => !t.external)
        .map((t) => ({ ...asTrack(t), file: true, facts: trackFacts(t) })),
      ...servers.map((s) => ({ ...serverTrack(s), facts: serverFacts(s) })),
      ...subtitleTracks
        .filter(
          (t) =>
            t.external &&
            !t.server &&
            !Object.values(retimed).some((c) => c.name === t.title)
        )
        .map((t) => ({ ...asTrack(t), facts: trackFacts(t) })),
    ],
    subtitleText,
    subtitleLift: shownLift,
    thumbnails,
    togglePlay: () => {
      endIncident('cancelled');
      ++interaction.current;
      failover.cancelObserved();
      pausedIntent.current = !live.current.paused;
      openingDeadline.current?.setPaused?.(pausedIntent.current);
      if (pausedIntent.current) recovery?.suspend();
      automaticTerminal.cancel();
      engine.setPaused(pausedIntent.current);
    },
    setPaused: (paused) => {
      endIncident('cancelled');
      ++interaction.current;
      failover.cancelObserved();
      pausedIntent.current = paused;
      openingDeadline.current?.setPaused?.(paused);
      if (paused) recovery?.suspend();
      automaticTerminal.cancel();
      engine.setPaused(paused);
    },
    seek: (ms, snapMs) => {
      endIncident('cancelled');
      ++interaction.current;
      failover.cancelObserved();
      requestedPosition.current = ms;
      // Keep a new user seek authoritative. It neither grants a new budget
      // nor authorizes an automatic switch to a different version.
      openingDeadline.current?.reopening?.recordUserSeek(ms);
      automaticTerminal.cancel();
      engine.seek(ms, snapMs);
      playhead.set({ positionMs: ms });
    },
    setVolume: (volume) => setVolume(volume),
    toggleMute: () => {
      const { volume, muted } = live.current;
      setVolume(muted && volume === 0 ? 0.5 : volume, !muted);
    },
    setRate:
      engine.setRate &&
      ((rate) => {
        endIncident('cancelled');
        ++interaction.current;
        failover.cancelObserved();
        if (recovering.current)
          recovering.current = { ...recovering.current, rate };
        engine.setRate!(rate);
      }),
    setAudio: (id) => {
      endIncident('cancelled');
      if (recovering.current)
        recovering.current = { ...recovering.current, audio: undefined };
      ++interaction.current;
      failover.cancelObserved();
      setAudio(id);
    },
    setSubtitle: (id) => {
      endIncident('cancelled');
      manualSubtitle.current = true;
      if (recovering.current)
        recovering.current = { ...recovering.current, subtitle: undefined };
      ++interaction.current;
      failover.cancelObserved();
      setSubtitle(id);
    },
    setSubtitleDelay: timing.setSubtitleDelay,
    skipAhead: engine.skipAhead && ((skips) => engine.skipAhead!(skips)),
    // Also for players without styles: the page lifts the subtitle it draws for them.
    liftSubtitles: lift.set,
    canReadSubtitle: (id) =>
      servers.some((s) => s.id === id) || !!engine.ownText?.(id),
    subtitleLines: async () => {
      const text = shown ? await timing.readSubtitle(shown) : null;
      return text === null ? null : plainLines(parseSubtitle(text));
    },
    autoSync: timing.autoSync,
    subtitleFiles: engine.subtitleFiles,
    toggleFullscreen:
      engine.toggleFullscreen && (() => engine.toggleFullscreen!()),
    togglePictureInPicture:
      engine.togglePictureInPicture && (() => engine.togglePictureInPicture!()),
    setPictureInPicture: (open) => {
      inPip.current = open;
      active.current.setPictureInPicture?.(open);
    },
    setFrame: engine.setFrame && ((frame) => engine.setFrame!(frame)),
    chapters: chapters?.length ? chapters : opts.chapters,
    stats: (stats || stream) && {
      pages: [
        ...(stats?.pages ?? []),
        ...(stream ? [{ id: STREAM_PAGE, label: t`Stream engine` }] : []),
      ],
      page: statsPage,
      show: (page) => {
        stats?.draw?.(page === STREAM_PAGE ? null : page);
        setStatsPage(page);
      },
      rows: statsRows,
    },
    external: engine.external,
    close: engine.closeWindow && (() => engine.closeWindow!()),
    queueNext: engine.queueNext && ((next) => engine.queueNext!(next)),
    sound: engine.sound,
    fit: engine.fits,
    retry,
    goLive: liveSource ? reopen : undefined,
  };
}
