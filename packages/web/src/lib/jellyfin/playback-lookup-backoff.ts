export interface PlaybackLookupWindow {
  /** Original monotonic deadline. A rate-limited lookup cannot renew the Play action. */
  until: number;
  current: () => boolean;
}

const MAX_QUOTA_RETRIES = 2;
const MIN_RETRY_MS = 250;

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const cancel = () => {
      clearTimeout(timer);
      reject(signal.reason);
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
  request: () => Promise<T>,
  retryAfter: (error: unknown) => number | undefined,
  window: PlaybackLookupWindow,
  signal: AbortSignal
): Promise<T> {
  for (let retries = 0; ; retries++) {
    try {
      return await request();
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
        signal.aborted ||
        !window.current() ||
        !(performance.now() + delay < window.until)
      )
        throw error;
      await wait(delay, signal);
      // Timers can be delayed while the page sleeps, or a manual selection
      // can replace the action without unmounting the entire player.
      if (
        signal.aborted ||
        !window.current() ||
        !(performance.now() < window.until)
      )
        throw error;
    }
  }
}
