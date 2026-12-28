/** An in-memory action marker; never part of the playback address or history. */
export interface VenaryoAutomaticIntent {
  readonly itemId: string;
  readonly viewer: object;
  readonly prepareMediated: boolean;
  readonly expiresAt: number;
  readonly sourceLimit?: number;
  readonly startupUntil?: number;
  /** A Continue or episode transition with a named preference, never a manual source. */
  readonly resume?: {
    readonly sourceId?: string;
    readonly startMs: number;
    readonly timeline?: import('./persistent-stall.js').ResumeEvidence;
    readonly replacement?: true;
  };
  readonly ranking?: RecoveryRanking;
  readonly discoveryBudget?: RecoveryDiscoveryBudget;
  readonly alternate?: {
    readonly sourceId: string;
    readonly startMs: number;
    readonly attempted: readonly string[];
    readonly following?: readonly string[];
  };
}

/** Only one fresh discovery per unopened automatic handoff chain. A new
 * playback incident after genuine playback gets a distinct budget. */
export interface RecoveryDiscoveryBudget {
  used: boolean;
}
const legacyDiscoveryBudgets = new WeakMap<
  VenaryoAutomaticIntent,
  RecoveryDiscoveryBudget
>();
export function automaticDiscoveryBudget(owner: VenaryoAutomaticIntent) {
  if (owner.discoveryBudget) return owner.discoveryBudget;
  const previous = legacyDiscoveryBudgets.get(owner);
  if (previous) return previous;
  const budget = { used: false };
  legacyDiscoveryBudgets.set(owner, budget);
  return budget;
}

export function claimDiscoveryRefresh(budget: RecoveryDiscoveryBudget) {
  if (budget.used) return false;
  budget.used = true;
  return true;
}

/** Snapshot of an authorized playback action, without any media URLs. */
export interface RecoveryRanking {
  readonly ids: readonly string[];
  /** A no-fallback binge-group preference may not authorize unrelated versions. */
  readonly restrict?: boolean;
}

const capturedRankings = new WeakMap<VenaryoAutomaticIntent, RecoveryRanking>();
export function automaticRanking(owner: VenaryoAutomaticIntent) {
  return owner.ranking ?? capturedRankings.get(owner);
}

export function captureAutomaticRanking(
  owner: VenaryoAutomaticIntent,
  offered: readonly { Id?: string | null }[]
) {
  if (automaticRanking(owner)) return;
  const ids = uniqueOfferedIds(offered);
  if (ids.length) capturedRankings.set(owner, { ids });
}

function uniqueOfferedIds(offered: readonly { Id?: string | null }[]) {
  const counts = new Map<string, number>();
  for (const { Id } of offered)
    if (Id) counts.set(Id, (counts.get(Id) ?? 0) + 1);
  return [...counts].filter(([, count]) => count === 1).map(([id]) => id);
}

/** Reconcile only freshly offered, unique IDs with the captured priority.
 * A missing failed ID must not discard all remaining authorized candidates. */
export function rankedRecoveryCandidates<T extends { Id?: string | null }>(
  offered: readonly T[],
  failed: string,
  attempted: readonly string[],
  ranking?: RecoveryRanking
): T[] {
  const unique = uniqueOfferedIds(offered);
  const allowed = new Set(unique);
  const order = ranking
    ? [...ranking.ids, ...(ranking.restrict ? [] : unique)]
    : unique;
  const seen = new Set([...attempted, failed]);
  const byId = new Map(offered.map((source) => [source.Id, source]));
  const candidates: T[] = [];
  for (const id of order) {
    if (!allowed.has(id) || seen.has(id)) continue;
    seen.add(id);
    const source = byId.get(id);
    if (source) candidates.push(source);
  }
  return candidates;
}

/** Reuse an eligible cached list; only once it is exhausted ask for one
 * explicit fresh discovery. The caller owns the action's existing budget and
 * cancellation. Never poll or cancel another observer's shared query. */
export async function candidateAfterDiscovery<T, R>(
  current: () => boolean,
  read: (refresh: boolean) => Promise<T>,
  select: (info: T) => R | undefined,
  claimRefresh: () => boolean = () => true
): Promise<R | undefined> {
  if (!current()) return;
  const cached = await read(false);
  if (!current()) return;
  const candidate = select(cached);
  if (candidate !== undefined || !current() || !claimRefresh())
    return candidate;
  const fresh = await read(true);
  if (!current()) return;
  return select(fresh);
}

/** Keep the binge-only policy, including the pre-existing single-version
 * exception, before looking at a remembered source or its timeline proof. */
export function eligibleContinuationVersions<
  T extends { aiostreams?: { bingeGroup?: string | null } | null },
>(sources: readonly T[], current: T, fallbackFirst: boolean): T[] {
  const group = current.aiostreams?.bingeGroup;
  const same = group
    ? sources.filter((source) => source.aiostreams?.bingeGroup === group)
    : [];
  if (!fallbackFirst) return sources.length === 1 ? [...sources] : same;
  // Prefer the same binge group in its ranked order, then preserve the order
  // of other authorized choices.
  return [...same, ...sources.filter((source) => !same.includes(source))];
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
  resume?: VenaryoAutomaticIntent['resume'],
  ranking?: RecoveryRanking
) {
  pending = {
    itemId,
    viewer,
    prepareMediated: !resume && prepareMediated,
    resume,
    ranking,
    discoveryBudget: { used: false },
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
    ranking: automaticRanking(owner),
    discoveryBudget: automaticDiscoveryBudget(owner),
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
  nextVersion: (signal: AbortSignal) => Promise<T | undefined>,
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
      next = await nextVersion(signal);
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
