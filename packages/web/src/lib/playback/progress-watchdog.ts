export const PROGRESS_STALL_MS = 20_000;
/** Upper bound per opening, even if bytes or buffered ranges keep arriving. */
export const OPENING_HARD_LIMIT_MS = 38_000;
/** Some native HLS stacks expose no per-segment activity before metadata. */
export const NATIVE_HLS_UNOBSERVED_MS = 30_000;
export const nativeHlsIdleLimit = (
  observedActivity: boolean,
  stalled: boolean
) =>
  observedActivity || stalled ? PROGRESS_STALL_MS : NATIVE_HLS_UNOBSERVED_MS;
const MAX_SAMPLE_GAP_MS = 3_500;
const MIN_ADVANCE_MS = 100;
const END_GUARD_MS = 1_000;

/** Half-open window; a completion at the exact cutoff is already late. */
export const openingTimeLeft = (until: number, now = performance.now()) =>
  Math.max(0, until - now);

export const canDispatchOpening = (until?: number, now = performance.now()) =>
  until === undefined || openingTimeLeft(until, now) > 0;

/** A same-source recovery has one active budget, including across renderer changes. */
export function createStalledReopenBudget(now: number, paused: boolean) {
  let until = now + OPENING_HARD_LIMIT_MS;
  let userPositionMs: number | undefined;
  let remaining: number | undefined = paused
    ? OPENING_HARD_LIMIT_MS
    : undefined;
  return {
    until: () => (remaining === undefined ? until : undefined),
    // Ownership is source-wide: replacing a rejected renderer is not permission
    // to discard the user's seek or choose a different version on expiry.
    get userPositionMs() {
      return userPositionMs;
    },
    recordUserSeek(positionMs: number) {
      userPositionMs = positionMs;
    },
    setPaused(next: boolean, at: number) {
      if (next) remaining ??= openingTimeLeft(until, at);
      else if (remaining !== undefined) {
        until = at + remaining;
        remaining = undefined;
      }
    },
  };
}

// Only count contiguous foreground time with active playback intent.
export function createOpeningWatchdog(until: number) {
  let last: number | undefined;
  let elapsed = 0;
  let deadlineReported = false;
  const reset = () => {
    last = undefined;
    elapsed = 0;
  };
  return {
    reset,
    activity(now: number): boolean {
      if (!Number.isFinite(now) || now >= until) return false;
      last = now;
      elapsed = 0;
      return true;
    },
    sample(
      now: number,
      eligible: boolean,
      idleLimit = PROGRESS_STALL_MS
    ): 'idle' | 'deadline' | undefined {
      if (!eligible || !Number.isFinite(now)) {
        reset();
        return;
      }
      if (now >= until) {
        if (deadlineReported) return;
        deadlineReported = true;
        return 'deadline';
      }
      if (last === undefined || now <= last || now - last > MAX_SAMPLE_GAP_MS)
        elapsed = 0;
      else elapsed += now - last;
      last = now;
      if (elapsed < idleLimit) return;
      reset();
      return 'idle';
    },
  };
}
/** Each HLS media-part XHR owns its fraction of the opening while still current. */
export function createHlsRequestProgress() {
  const active = new Map<'main' | 'audio', object>();
  return {
    start(kind: 'main' | 'audio', request: object) {
      active.set(kind, request);
      let previous = 0;
      return {
        observe(bytes: number, trusted: boolean, status: number): boolean {
          if (
            active.get(kind) !== request ||
            !trusted ||
            !Number.isInteger(status) ||
            status < 200 ||
            status >= 300 ||
            !Number.isFinite(bytes) ||
            bytes <= previous
          )
            return false;
          previous = bytes;
          return true;
        },
        end() {
          if (active.get(kind) === request) active.delete(kind);
        },
      };
    },
  };
}

/** An opening that resumes must prove actual advancement, not just playing
 * or one timestamp jump from initial seeking. Discontinuities require a
 * fresh pair of foreground samples from the same renderer. */
export function createOpeningProgress() {
  let armed = false;
  let previous: { at: number; position: number } | undefined;
  return {
    arm() {
      armed = true;
      previous = undefined;
    },
    cancel() {
      armed = false;
      previous = undefined;
    },
    reset() {
      previous = undefined;
    },
    sample(at: number, position: number, rate: number, eligible: boolean) {
      if (!armed) return false;
      if (
        !eligible ||
        !Number.isFinite(at) ||
        !Number.isFinite(position) ||
        position < 0 ||
        !Number.isFinite(rate) ||
        rate <= 0
      ) {
        previous = undefined;
        return false;
      }
      const prior = previous;
      previous = { at, position };
      if (!prior) return false;
      const dt = at - prior.at,
        diff = position - prior.position;
      if (
        dt <= 0 ||
        dt > MAX_SAMPLE_GAP_MS ||
        diff < MIN_ADVANCE_MS ||
        diff > dt * rate * 1.5 + 250
      )
        return false;
      armed = false;
      return true;
    },
  };
}
interface Sample {
  nowMs: number;
  positionMs: number;
  durationMs: number;
  live?: boolean;
  eligible: boolean;
}

/** Measures an observed playback clock, not network traffic or a waiting event.
 * Long scheduling gaps, user actions and unknown timelines break observation. */
export function createProgressWatchdog() {
  let lastSample: number | undefined;
  let anchor = 0;
  let stationaryMs = 0;
  let reported = false;
  const reset = () => {
    lastSample = undefined;
    stationaryMs = 0;
  };
  return {
    reset,
    rearm() {
      // A user action cancels the outstanding decision. Observe a new stall
      // from scratch, without treating the discontinuity as lost progress.
      reset();
      reported = false;
    },
    sample({
      nowMs,
      positionMs,
      durationMs,
      live = false,
      eligible,
    }: Sample): 'stalled' | 'resumed' | undefined {
      if (
        !eligible ||
        !Number.isFinite(nowMs) ||
        !Number.isFinite(positionMs) ||
        positionMs < 0 ||
        (!live &&
          (!Number.isFinite(durationMs) ||
            durationMs - positionMs <= END_GUARD_MS))
      ) {
        reset();
        return;
      }
      const elapsed = lastSample === undefined ? 0 : nowMs - lastSample;
      const advanced =
        lastSample !== undefined &&
        elapsed > 0 &&
        elapsed <= MAX_SAMPLE_GAP_MS &&
        positionMs - anchor >= MIN_ADVANCE_MS;
      if (reported && advanced) {
        // Genuine advancement ends only this incident. A later independent
        // stall must accumulate a full fresh budget on the same renderer.
        reported = false;
        stationaryMs = 0;
        anchor = positionMs;
        lastSample = nowMs;
        return 'resumed';
      }
      const discontinuity =
        lastSample === undefined ||
        elapsed <= 0 ||
        elapsed > MAX_SAMPLE_GAP_MS ||
        positionMs < anchor ||
        positionMs - anchor >= MIN_ADVANCE_MS;
      lastSample = nowMs;
      if (discontinuity) {
        anchor = positionMs;
        stationaryMs = 0;
        return;
      }
      stationaryMs += elapsed;
      if (reported || stationaryMs < PROGRESS_STALL_MS) return;
      reported = true;
      return 'stalled';
    },
  };
}

/** Recheck user intent and media progress after any asynchronous access gate. */
export function shouldReopenStalledSource(
  observedMs: number,
  requestedMs: number,
  currentMs: number,
  paused: boolean
): boolean {
  return (
    !paused &&
    Number.isFinite(currentMs) &&
    currentMs >= 0 &&
    requestedMs === observedMs &&
    Math.abs(currentMs - observedMs) < 250
  );
}
