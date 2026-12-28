import React from 'react';
import { t } from '@lingui/core/macro';
import type { SourceInfo } from '@/lib/jellyfin/types';
import { settings } from '@/lib/settings';
import { appLog } from '@/lib/hosts/shell/bridge';
import { useLatest } from '@/hooks/use-latest';
import type { PlayerState } from './controller';
import { scopedVersionFailures } from './version-failure-cache';
import { createAutomaticTerminalFailover } from './automatic-terminal-failover';

/** Buffering this long while playing counts as the version failing. */
const STALL_MS = 15_000;

/** Temporary observations for automatic selection only; manual choices are never blocked. */
const observations = scopedVersionFailures();

export function noteFailed(
  viewer: object,
  itemId: string,
  source: SourceInfo
): void {
  if (source.Id) observations(viewer).note(itemId, source.Id);
}

export function noteStarted(viewer: object, itemId: string): void {
  observations(viewer).clear(itemId);
}

/** The versions after `source` in the list that haven't failed here, to fail over to. */
export function nextVersions(
  viewer: object,
  itemId: string,
  versions: SourceInfo[],
  source: SourceInfo
): SourceInfo[] {
  const at = versions.findIndex((v) => v.Id === source.Id);
  if (at < 0) return [];
  return versions
    .slice(at + 1)
    .filter(
      (v) => v.Id !== source.Id && !observations(viewer).has(itemId, v.Id!)
    );
}

interface Retry {
  label: string;
  run(): void;
}

interface Actions {
  positionMs(): number;
  owner(): () => boolean;
  observed?(opening: boolean): (() => boolean) | undefined;
  /** Opens the version again from `positionMs`. */
  load(positionMs: number, stall?: 'automatic' | 'manual'): void;
  /** Shows `error`, offering `retry`. */
  failed(error: string, retry: Retry): void;
  /** Takes back a failure a stall showed, as the stream moves again. */
  cleared(): void;
  next(positionMs: number): Promise<boolean>;
  stalledNext?(
    positionMs: number,
    signal: AbortSignal,
    lookupUntil: number,
    opening?: () => boolean
  ): Promise<boolean>;
  stillStalled?(positionMs: number): boolean;
}

export interface Failover {
  /** The version failed to play, offering `retry` when failover can't help. */
  failed(error: string, retry?: Retry): void;
  observedStall(positionMs: number, opening?: () => boolean): void;
  openingExpired(
    positionMs: number,
    mayAdvance: boolean,
    stillOwns: () => boolean
  ): void;
  observedRecovery(): void;
  cancelObserved(): void;
}

/**
 * Keeps a version playing: one that fails or stalls once it has played is
 * opened again from where it stopped, and the next version plays when that
 * fails too or a version never starts. With failover off, or none left, the
 * failure shows with a way to try again.
 */
export function useFailover(
  enabled: boolean,
  startMs: number,
  state: Pick<PlayerState, 'started' | 'waiting' | 'paused' | 'error'>,
  actions: Actions,
  observesProgress = false
): Failover {
  const latest = useLatest({ enabled, state, actions });
  const [persistent] = React.useState(() => {
    let pending = createAutomaticTerminalFailover();
    return {
      offer: (args: Parameters<typeof pending.offer>[0]) => pending.offer(args),
      cancel: () => {
        pending.cancel();
        pending = createAutomaticTerminalFailover();
      },
    };
  });
  React.useEffect(() => () => persistent.cancel(), [persistent]);
  const [failover] = React.useState(() => {
    let reopened = false;
    let resumeAt = startMs;
    let stalled = false;
    let observedError = false;
    const failed = (error: string, retry?: Retry) => {
      persistent.cancel();
      observedError = false;
      const { enabled, state, actions } = latest.current;
      const at = state.started ? actions.positionMs() : resumeAt;
      const load = () => {
        resumeAt = at;
        actions.load(at);
      };
      const fail = () =>
        actions.failed(error, retry ?? { label: t`Try again`, run: load });
      if (!enabled || !settings.failover.enabled.read()) return fail();
      if (state.started && !reopened) {
        reopened = true;
        appLog('info', `failover: opening the version again: ${error}`);
        return load();
      }
      const owns = actions.owner();
      const declined = () => {
        if (owns()) fail();
      };
      void actions.next(at).then((moved) => {
        if (!moved) declined();
      }, declined);
    };
    return {
      failed,
      openingExpired(
        positionMs: number,
        mayAdvance: boolean,
        stillOwns: () => boolean
      ) {
        persistent.cancel();
        observedError = false;
        const { enabled, actions } = latest.current;
        const incident = actions.observed?.(true);
        const valid = () => stillOwns() && (!incident || incident());
        const decline = () => {
          if (!valid()) return;
          actions.failed(t`This version didn't start.`, {
            label: t`Try again`,
            run: () => actions.load(positionMs, 'manual'),
          });
        };
        if (
          !mayAdvance ||
          !enabled ||
          !settings.failover.enabled.read() ||
          !persistent.offer({
            allowed: !!actions.stalledNext,
            positionMs,
            next: (at, signal, lookupUntil) =>
              actions.stalledNext!(at, signal, lookupUntil, valid),
            onDecline: decline,
          })
        )
          decline();
      },
      observedStall(positionMs: number, opening?: () => boolean) {
        const { enabled, state, actions } = latest.current;
        if (
          !enabled ||
          !settings.failover.enabled.read() ||
          (!opening && (!state.started || state.paused)) ||
          state.error ||
          !Number.isFinite(positionMs) ||
          positionMs < 0
        )
          return;
        const stillOwnsIncident = actions.observed?.(!!opening);
        const error = t({
          comment: 'Follows "Playback failed:"',
          message: 'the stream stalled',
        });
        const load = (mode: 'automatic' | 'manual') => {
          resumeAt = positionMs;
          observedError = false;
          actions.load(positionMs, mode);
        };
        // A second independently observed stall may advance an automatic
        // selection once. A named/manual choice never enters this lane.
        if (reopened || opening) {
          const decline = () => {
            if (stillOwnsIncident && !stillOwnsIncident()) return;
            if (
              opening
                ? !opening()
                : actions.stillStalled && !actions.stillStalled(positionMs)
            )
              return;
            observedError = true;
            actions.failed(error, {
              label: t`Try again`,
              run: () => load('manual'),
            });
          };
          if (
            !persistent.offer({
              allowed: !!actions.stalledNext,
              positionMs,
              next: (at, signal, lookupUntil) =>
                actions.stalledNext!(at, signal, lookupUntil, opening),
              onDecline: decline,
            })
          )
            decline();
          return;
        }
        reopened = true;
        load('automatic');
      },
      cancelObserved() {
        persistent.cancel();
      },
      observedRecovery() {
        persistent.cancel();
        if (!observedError) return;
        observedError = false;
        latest.current.actions.cleared();
      },
      stall() {
        stalled = true;
        failed(
          t({
            comment: 'Follows "Playback failed:"',
            message: 'the stream stalled',
          })
        );
      },
      moving() {
        if (!stalled) return;
        stalled = false;
        if (latest.current.state.error) latest.current.actions.cleared();
      },
    };
  });

  const { started, waiting, paused, error } = state;
  const stuck =
    !observesProgress && enabled && started && waiting && !paused && !error;
  React.useEffect(() => {
    if (!stuck) return;
    const timer = setTimeout(() => failover.stall(), STALL_MS);
    return () => clearTimeout(timer);
  }, [failover, stuck]);
  React.useEffect(() => {
    if (!waiting) failover.moving();
  }, [failover, waiting]);

  return failover;
}
