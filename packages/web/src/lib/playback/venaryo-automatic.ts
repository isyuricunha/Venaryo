/** An in-memory action marker; never part of the playback address or history. */
export interface VenaryoAutomaticIntent {
  readonly itemId: string;
  readonly viewer: object;
  readonly prepareMediated: boolean;
  readonly expiresAt: number;
  readonly sourceLimit?: number;
  readonly startupUntil?: number;
  /** Present only for a user-initiated Continue action, never for a manual source. */
  readonly resume?: { readonly sourceId?: string; readonly startMs: number };
  readonly alternate?: {
    readonly sourceId: string;
    readonly startMs: number;
    readonly attempted: readonly string[];
    readonly following?: readonly string[];
  };
}

let pending: VenaryoAutomaticIntent | undefined;
const HANDOFF_MS = 2_000;
const STARTUP_BUDGET_MS = 90_000;
const DEFAULT_STARTUP_SOURCES = 6;

export function stageVenaryoAutomaticIntent(
  itemId: string,
  viewer: object,
  prepareMediated = true,
  limit = DEFAULT_STARTUP_SOURCES,
  resume?: VenaryoAutomaticIntent['resume']
) {
  pending = {
    itemId,
    viewer,
    prepareMediated: !resume && prepareMediated,
    resume,
    sourceLimit:
      Number.isInteger(limit) && limit >= 1 && limit <= 12
        ? limit
        : DEFAULT_STARTUP_SOURCES,
    expiresAt: performance.now() + HANDOFF_MS,
    startupUntil: performance.now() + STARTUP_BUDGET_MS,
  };
}

export function takeVenaryoAutomaticIntent({
  itemId,
  sourceId,
  startMs,
  playlist,
}: {
  itemId?: string;
  sourceId?: string;
  startMs?: number;
  playlist?: string;
}): VenaryoAutomaticIntent | undefined {
  const previous = pending;
  pending = undefined;
  return previous?.itemId === itemId &&
    previous &&
    previous.expiresAt > performance.now() &&
    matchesAutomaticStartup(previous, sourceId, startMs) &&
    !playlist
    ? previous
    : undefined;
}

/** Named alternates retain the in-memory action only through an exact handoff. */
export function matchesAutomaticStartup(
  owner: VenaryoAutomaticIntent,
  sourceId?: string,
  startMs?: number
): boolean {
  return owner.alternate
    ? owner.alternate.sourceId === sourceId &&
        owner.alternate.startMs === startMs
    : owner.resume
      ? owner.resume.sourceId === (sourceId || undefined) &&
        owner.resume.startMs === startMs
      : !sourceId && startMs === 0;
}

export function stageVenaryoStartupAlternate(
  owner: VenaryoAutomaticIntent,
  failedId: string,
  nextId: string,
  startMs: number,
  following: readonly string[] = []
): boolean {
  const attempted = owner.alternate?.attempted ?? [];
  const now = performance.now();
  if (
    owner.startupUntil === undefined ||
    now >= owner.startupUntil ||
    attempted.length + 1 >= (owner.sourceLimit ?? DEFAULT_STARTUP_SOURCES) ||
    !failedId ||
    !nextId ||
    failedId === nextId ||
    attempted.includes(nextId) ||
    (owner.alternate && owner.alternate.sourceId !== failedId) ||
    !Number.isFinite(startMs) ||
    startMs < 0
  )
    return false;
  pending = {
    ...owner,
    prepareMediated: false,
    expiresAt: now + HANDOFF_MS,
    alternate: {
      sourceId: nextId,
      startMs: Math.round(startMs),
      attempted: [...attempted, failedId],
      following: [...new Set(following)]
        .filter(
          (id) =>
            !!id && id !== nextId && id !== failedId && !attempted.includes(id)
        )
        .slice(
          0,
          (owner.sourceLimit ?? DEFAULT_STARTUP_SOURCES) - attempted.length - 2
        ),
    },
  };
  return true;
}

/**
 * An accepted lease can resume once in its existing player. The owner is the
 * actual Play action object, not a playback URL, elapsed time, or item tuple.
 */
export function makeVenaryoNativeRetry(
  owner: VenaryoAutomaticIntent,
  sourceId: string,
  currentOwner: () => VenaryoAutomaticIntent | undefined,
  retry: (
    id: string,
    startMs: number,
    paused: boolean,
    recovery?: import('./recovery-preferences.js').RecoveryPreferences,
    manualRetry?: true
  ) => void
) {
  let used = false;
  return (
    startMs: number,
    paused = false,
    recovery?: import('./recovery-preferences.js').RecoveryPreferences,
    manualRetry?: true
  ): boolean => {
    if (
      used ||
      currentOwner() !== owner ||
      !Number.isFinite(startMs) ||
      startMs < 0
    )
      return false;
    used = true;
    retry(sourceId, startMs, paused, recovery, manualRetry);
    return true;
  };
}

/** An in-page exact override is named playback even without a source in the URL. */
export function nativePlaybackLookup(sourceId: string, instead?: string) {
  const explicit = instead || sourceId || undefined;
  return { explicit, useRankedList: !explicit };
}

type ReportDecision = (
  reason: import('./startup-diagnostic.js').SwitchReason
) => void;

/** One ordered native transition on terminal startup failure, not a health observation. */
export function makeVenaryoStartupTransition<
  T extends string | { id: string; following: readonly string[] },
>(
  stillOwnsPlayback: () => boolean,
  nextVersion: () => Promise<T | undefined>,
  play: (candidate: T, startMs: number, report?: ReportDecision) => boolean
) {
  let exhausted = false;
  return async (
    startMs: number,
    signal: AbortSignal,
    report?: ReportDecision
  ): Promise<boolean> => {
    if (
      exhausted ||
      signal.aborted ||
      !Number.isFinite(startMs) ||
      startMs < 0 ||
      !stillOwnsPlayback()
    ) {
      report?.('unowned');
      return false;
    }
    exhausted = true;
    let next: T | undefined;
    try {
      next = await nextVersion();
    } catch {
      report?.('lookup-failed');
      return false;
    }
    if (signal.aborted || !stillOwnsPlayback()) {
      report?.('cancelled');
      return false;
    }
    if (!next) {
      report?.('no-next-source');
      return false;
    }
    const moved = play(next, startMs, report);
    report?.(moved ? 'advance' : 'handoff-rejected');
    return moved;
  };
}
