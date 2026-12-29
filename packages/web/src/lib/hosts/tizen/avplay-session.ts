/** AVPlay is a singleton. Native callbacks can arrive after close or source switching. */
export function avPlaySessions() {
  let owner: object | null = null;
  return () => {
    const instance = {};
    owner = instance;
    const current = () => owner === instance;
    return {
      current,
      release() {
        if (!current()) return false;
        owner = null;
        return true;
      },
      only<A extends unknown[]>(callback: (...args: A) => void) {
        return (...args: A) => {
          if (current()) callback(...args);
        };
      },
    };
  };
}

type NativeCloser = {
  getState(): string;
  setSilentSubtitle(on: boolean): void;
  setListener(listener: object): void;
  stop(): void;
  close(): void;
};

/** Closing is valid in any open state, even if an optional cleanup is rejected. */
export function closeNativeSession(av: NativeCloser) {
  if (av.getState() === 'NONE') return;
  try {
    av.setSilentSubtitle(true);
  } catch {}
  try {
    av.setListener({});
  } catch {}
  try {
    if (av.getState() !== 'IDLE') av.stop();
  } catch {}
  av.close();
}
