/** The UI and the translation service both cut at Unicode code points, not UTF-16 units. */
export function reviewPreview(text: string) {
  if (text.length <= 450) return { text, clipped: false };
  let end = 0;
  let length = 0;
  for (const point of text) {
    if (length++ === 450) {
      const prefix = text.slice(0, end);
      const boundary = /\s+\S*$/u.exec(prefix)?.index;
      const cut =
        !/\s/u.test(point) && boundary !== undefined && boundary >= 300
          ? boundary
          : end;
      return { text: text.slice(0, cut), clipped: true };
    }
    end += point.length;
  }
  return { text, clipped: false };
}

/**
 * A single drawer may show many visible reviews. A slot is reserved before an
 * async task starts; scrolling away or closing removes a waiter immediately.
 * Reserve neither a connection nor a server translation while waiting.
 */
export function makeTranslationQueue() {
  const waiting = new Set<() => void>();
  let active = 0;
  const abort = () => new DOMException('aborted', 'AbortError');
  return async <T>(signal: AbortSignal, start: () => Promise<T>) => {
    if (signal.aborted) throw abort();
    if (active < 2) active++;
    else
      await new Promise<void>((resolve, reject) => {
        const admit = () => {
          signal.removeEventListener('abort', cancel);
          resolve();
        };
        const cancel = () => {
          waiting.delete(admit);
          reject(abort());
        };
        waiting.add(admit);
        signal.addEventListener('abort', cancel, { once: true });
      });
    try {
      if (signal.aborted) throw abort();
      return await start();
    } finally {
      const next = waiting.values().next().value;
      if (next) {
        waiting.delete(next);
        next();
      } else active--;
    }
  };
}
