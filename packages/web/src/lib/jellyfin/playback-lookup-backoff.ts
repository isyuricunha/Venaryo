export interface PlaybackLookupWindow {
  /** Original monotonic deadline. A rate-limited lookup cannot renew it. */
  until: number;
  current: () => boolean;
}

const MAX_QUOTA_RETRIES = 2;
const MIN_RETRY_MS = 250;
const aborted = () => new DOMException(undefined, 'AbortError');
const expired = () => new DOMException(undefined, 'TimeoutError');

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason ?? aborted());
    const cancel = () => {
      clearTimeout(timer);
      reject(signal.reason ?? aborted());
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', cancel);
      resolve();
    }, ms);
    signal.addEventListener('abort', cancel, { once: true });
  });
}

/**
 * A throttled PlaybackInfo query did not open the provider's media. Wait for
 * the server, then repeat the same query instead of spending a source slot.
 * Media requests, manual selections and unrelated queries never use this.
 */
export async function withinPlaybackQuota<T>(
  request: (signal: AbortSignal) => Promise<T>,
  retryAfter: (error: unknown) => number | undefined,
  window: PlaybackLookupWindow,
  signal: AbortSignal
): Promise<T> {
  if (signal.aborted) throw signal.reason ?? aborted();
  if (!window.current()) throw aborted();
  const left = window.until - performance.now();
  if (!Number.isFinite(left) || left <= 0) throw expired();
  const controller = new AbortController();
  const cancel = () => controller.abort(signal.reason);
  signal.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(() => controller.abort(expired()), Math.ceil(left));
  const current = () =>
    !controller.signal.aborted &&
    performance.now() < window.until &&
    window.current();
  try {
    for (let retries = 0; ; retries++) {
      try {
        const result = await request(controller.signal);
        if (!current()) throw controller.signal.reason ?? aborted();
        return result;
      } catch (error) {
        const requested = retryAfter(error);
        if (
          requested === undefined ||
          !Number.isFinite(requested) ||
          requested < 0
        )
          throw error;
        const delay = Math.max(MIN_RETRY_MS, Math.ceil(requested));
        if (
          retries >= MAX_QUOTA_RETRIES ||
          !current() ||
          !(performance.now() + delay < window.until)
        )
          throw error;
        await wait(delay, controller.signal);
        // Timers can be delayed, or a different action may own the player.
        if (!current()) throw error;
      }
    }
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', cancel);
  }
}
