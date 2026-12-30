import { config as appConfig } from '../config/index.js';
import { createLogger } from '../logging/logger.js';
import {
  WatchSessionRepository,
  type PlayingTracks,
  type WatchSessionRow,
  type WatchDeviceIdentity,
} from '../db/repositories/watch-sessions.js';
import { PlaybackHandoffRepository } from '../db/repositories/playback-handoff.js';
import { dispatchPlayback } from './handoff/dispatch.js';
import type { ResolvedPlaybackSink } from './handoff/resolve.js';
import type { PlaybackEventKind } from './handoff/capability.js';
import { getWatchStateProvider } from './index.js';
import { playedThrough } from './local-provider.js';
import { scopeOf, type ContentRef, type WatchScope } from './types.js';
import { watchIdentityFor } from './canonical.js';

const logger = createLogger('watch-sessions');

const SWEEP_BATCH = 200;
/** Long enough to absorb a stop that arrives after the sweep closed the row. */
const CLOSED_RETENTION_MS = 6 * 3600_000;

export { sessionKeyFor } from './session-key.js';

export interface SessionContext {
  scope: WatchScope;
  sessionKey: string;
  /** The signed-in profile, empty for the owner. */
  user?: string;
  client?: {
    name?: string;
    device?: string;
    deviceId?: string;
    version?: string;
  };
  playSessionId?: string;
}

function watchDeviceOf(ctx: SessionContext): WatchDeviceIdentity | undefined {
  if (!ctx.client?.name || !ctx.client.deviceId) return undefined;
  return {
    name: ctx.client.name,
    deviceId: ctx.client.deviceId,
    userProfile: ctx.user ?? ctx.scope.profile,
  };
}

async function existingSession(ctx: SessionContext) {
  const device = watchDeviceOf(ctx);
  return device
    ? WatchSessionRepository.adoptDeviceKey(ctx.scope, ctx.sessionKey, device)
    : WatchSessionRepository.get(ctx.scope, ctx.sessionKey);
}

export async function openWatchSession(
  ctx: SessionContext,
  ref: ContentRef,
  opts: {
    positionMs?: number;
    durationMs?: number;
    paused?: boolean;
    live?: boolean;
  } & PlayingTracks = {}
): Promise<WatchSessionRow | null> {
  const identity = await watchIdentityFor(ref);
  await existingSession(ctx);
  return WatchSessionRepository.open(ctx.scope, ctx.sessionKey, {
    mediaSourceId: opts.mediaSourceId,
    audioStreamIndex: opts.audioStreamIndex,
    subtitleStreamIndex: opts.subtitleStreamIndex,
    userProfile: ctx.user ?? null,
    itemKey: identity.itemKey,
    kind: identity.kind,
    mediaType: identity.mediaType,
    baseId: identity.baseId,
    season: identity.season,
    episode: identity.episode,
    videoId: identity.videoId,
    playSessionId: ctx.playSessionId ?? null,
    deviceId: ctx.client?.deviceId ?? null,
    client: ctx.client?.name ?? null,
    deviceName: ctx.client?.device ?? null,
    appVersion: ctx.client?.version ?? null,
    positionMs: opts.positionMs ?? 0,
    durationMs: opts.durationMs ?? 0,
    paused: opts.paused ?? false,
    live: opts.live ?? false,
  });
}

/** The returned transition is set only on a pause edge, not on every tick. */
export async function checkInWatchSession(
  ctx: SessionContext,
  patch: {
    positionMs?: number;
    durationMs?: number;
    paused?: boolean;
  } & PlayingTracks
): Promise<{
  transition: 'pause' | 'start' | null;
  row: WatchSessionRow | null;
}> {
  const existing = await existingSession(ctx);
  const at = Date.now();
  await WatchSessionRepository.checkIn(ctx.scope, ctx.sessionKey, at, patch);

  if (!existing || existing.endedAt != null || patch.paused == null) {
    return { transition: null, row: existing };
  }
  if (existing.paused === patch.paused)
    return { transition: null, row: existing };
  return { transition: patch.paused ? 'pause' : 'start', row: existing };
}

export async function closeWatchSession(
  ctx: SessionContext
): Promise<WatchSessionRow | null> {
  if (!(await existingSession(ctx))) return null;
  return WatchSessionRepository.close(ctx.scope, ctx.sessionKey, Date.now());
}

/** Rebuilds the routing a stop needs from the sink row, with no config in hand. */
function sinkFromRow(row: {
  addonInstanceId: string;
  addonName: string | null;
  baseUrl: string;
  query: string;
  events: string[];
  types: string[];
  idPrefixes: string[] | null;
  pullUrl: string | null;
}): ResolvedPlaybackSink {
  return {
    instanceId: row.addonInstanceId,
    name: row.addonName ?? row.addonInstanceId,
    baseUrl: row.baseUrl,
    query: row.query,
    events: row.events as PlaybackEventKind[],
    pullable: !!row.pullUrl,
    types: row.types,
    idPrefixes: row.idPrefixes ?? undefined,
  };
}

/**
 * Closes playbacks nothing has reported on for a while, at the last position the
 * client sent. A client that dies never sends a stop, so without this the title
 * never leaves Continue Watching and never scrobbles. Pausing is safe: clients
 * keep reporting progress while paused.
 */
export async function sweepIdleWatchSessions(): Promise<{
  closed: number;
  reported: number;
}> {
  const idleMs = appConfig.watchState.sessionIdleTimeout * 1000;
  const rows = await WatchSessionRepository.listIdle(
    Date.now() - idleMs,
    SWEEP_BATCH
  );
  let closed = 0;
  let reported = 0;

  for (const session of rows) {
    const at = Date.now();
    const scope = scopeOf(session);
    let claimed = false;
    let recorded = false;
    try {
      const identity =
        session.client && session.deviceId
          ? {
              name: session.client,
              deviceId: session.deviceId,
              userProfile: session.userProfile ?? session.profile,
            }
          : null;
      const latest = () =>
        identity
          ? WatchSessionRepository.listForDevices(scope, [identity]).then(
              (r) => r[0]
            )
          : Promise.resolve(undefined);
      const superseded = (replacement: WatchSessionRow | undefined) =>
        !!replacement &&
        (replacement.lastCheckinAt > session.lastCheckinAt ||
          (replacement.lastCheckinAt === session.lastCheckinAt &&
            replacement.sessionKey !== session.sessionKey));
      const replacement = await latest();
      if (superseded(replacement)) {
        // Canonical or legacy can be the newest during a rolling upgrade.
        // Do not close a row that checked in while we read the replacement.
        if (
          replacement &&
          replacement.sessionKey !== session.sessionKey &&
          (await WatchSessionRepository.retireSuperseded(
            scope,
            session,
            replacement.lastCheckinAt
          ))
        )
          closed++;
        continue;
      }
      // Two replicas can select the same idle snapshot; only the successful
      // claimant may record its stop. A concurrent adoption invalidates the
      // legacy key and a progress update invalidates the old check-in.
      if (!(await WatchSessionRepository.claimIdle(session, at))) continue;
      claimed = true;
      closed++;
      if (session.live || superseded(await latest())) {
        recorded = true;
        continue;
      }
      const ref: ContentRef = {
        kind: session.kind,
        type: session.mediaType,
        baseId: session.baseId,
        season: session.season,
        episode: session.episode,
        videoId: session.videoId,
      };
      const row = await getWatchStateProvider().record(scope, {
        type: 'stop',
        at: session.lastCheckinAt,
        identity: await watchIdentityFor(ref),
        positionMs: session.positionMs,
        durationMs: session.durationMs || undefined,
      });
      recorded = true;
      // A later play may have started while the claimed stop was persisted.
      // The timestamp-guarded provider returns null for a rejected stop.
      // Do not scrobble an unapplied event (even an identical historical
      // timestamp is not proof this write happened) or a superseded playback.
      if (
        !row ||
        superseded(await latest()) ||
        !appConfig.watchState.reportEnabled
      )
        continue;
      const sinks = await PlaybackHandoffRepository.listSinks(scope);
      if (!sinks.length) continue;
      await dispatchPlayback(scope, sinks.map(sinkFromRow), {
        kind: 'stop',
        type: session.mediaType,
        videoId: session.videoId || session.baseId,
        baseId: session.baseId,
        itemKey: session.itemKey,
        season: session.season,
        episode: session.episode,
        at: session.lastCheckinAt,
        positionMs: session.positionMs,
        durationMs: session.durationMs || undefined,
        played: playedThrough(
          session.positionMs,
          session.durationMs || row?.durationMs
        ),
        sessionStartedAt: session.startedAt,
      });
      reported++;
    } catch (error) {
      if (claimed && !recorded) {
        // A failed history write can be retried by the next sweep. Only this
        // exact claim is released, never a changed or restarted playback.
        const reopened = await WatchSessionRepository.releaseIdleClaim(
          session,
          at
        ).catch((releaseError) => {
          logger.warn(
            {
              err:
                releaseError instanceof Error
                  ? releaseError.message
                  : String(releaseError),
            },
            'failed to release an idle playback claim'
          );
          return false;
        });
        if (reopened) closed--;
      }
      logger.warn(
        {
          uuid: session.uuid,
          profile: session.profile,
          itemKey: session.itemKey,
          err: error instanceof Error ? error.message : String(error),
        },
        'failed to close an idle playback'
      );
    }
  }

  await WatchSessionRepository.pruneClosed(Date.now() - CLOSED_RETENTION_MS);

  if (closed)
    logger.info(
      { closed, reported },
      'closed playbacks that stopped reporting'
    );
  return { closed, reported };
}
