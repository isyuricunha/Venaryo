import { translate } from '@vitalets/google-translate-api';
import { z } from 'zod';

export const translationOptions = z.object({
  revision: z.string().regex(/^[a-f0-9]{64}$/),
  language: z.enum([
    'ar',
    'ca',
    'de',
    'el',
    'en',
    'es',
    'fi',
    'fr',
    'he',
    'id',
    'it',
    'ms',
    'no',
    'nl',
    'pl',
    'pt',
    'ro',
    'ru',
    'sl',
    'sv',
    'tr',
    'zh-CN',
  ]),
  preview: z.boolean(),
});

type Options = z.infer<typeof translationOptions>;
type Store = {
  get(key: string): Promise<string | undefined>;
  set(key: string, value: string, ttl: number): Promise<unknown>;
};
type Context = { viewer: string; signal?: AbortSignal };
type Provider = (
  text: string,
  to: string,
  signal: AbortSignal
) => Promise<string>;
type Outcome = { text: string } | { error: unknown };
type Flight = {
  owner: string;
  controller: AbortController;
  waiters: Set<(outcome: Outcome) => void>;
};

const TTL = 86400;
const MAX_INPUT = 24000;
const MAX_RESULT = 96000;
const JOB_MS = 15000;
const BUSY_RETRY = 3;

class Unavailable extends Error {
  constructor(readonly retryAfter?: number) {
    super('Translation unavailable');
  }
}

export function reviewTranslationRetryAfter(error: unknown) {
  return error instanceof Unavailable ? error.retryAfter : undefined;
}

// Limit work to the requested prefix even if the original review is very long.
function previewOf(text: string) {
  if (text.length <= 450) return text;
  let end = 0,
    count = 0;
  for (const point of text) {
    if (count++ === 450) break;
    end += point.length;
  }
  const prefix = text.slice(0, end);
  const boundary = /\s+\S*$/u.exec(prefix)?.index;
  const cut =
    end < text.length &&
    !/\s/u.test(text[end]!) &&
    boundary !== undefined &&
    boundary >= 300
      ? boundary
      : end;
  return text.slice(0, cut);
}

export function chunks(text: string) {
  const result: string[] = [];
  while (text.length > 4000) {
    let end = text.lastIndexOf('\n', 3999);
    if (end < 2000) end = text.lastIndexOf(' ', 3999);
    if (end < 2000) end = /[\uD800-\uDBFF]/.test(text[3999]!) ? 3999 : 4000;
    result.push(text.slice(0, end));
    text = text.slice(end);
  }
  result.push(text);
  return result;
}

const google: Provider = async (text, to, signal) => {
  const { text: translated, raw } = await translate(text, {
    to,
    fetchOptions: {
      signal,
      timeout: 6000,
      size: 1024 * 1024,
      redirect: 'error',
    },
  });
  return raw.src === to ? text : translated;
};

// A SQL cache hit also writes last_accessed. Keep popular output in a small,
// process-local LRU, without changing the persistent 24-hour cache.
function hotCache() {
  const entries = new Map<
    string,
    { value: string; expires: number; weight: number }
  >();
  let weight = 0;
  const remove = (key: string) => {
    const entry = entries.get(key);
    if (entry) {
      entries.delete(key);
      weight -= entry.weight;
    }
  };
  return {
    get(key: string) {
      const entry = entries.get(key);
      if (!entry) return;
      if (Date.now() >= entry.expires) {
        remove(key);
        return;
      }
      entries.delete(key);
      entries.set(key, entry);
      return entry.value;
    },
    set(key: string, value: string) {
      remove(key);
      const size = 160 + 2 * (key.length + value.length);
      entries.set(key, {
        value,
        expires: Date.now() + 5 * 60000,
        weight: size,
      });
      weight += size;
      while (entries.size > 256 || weight > 1024 * 1024)
        remove(entries.keys().next().value!);
    },
  };
}

export function reviewTranslator(store: Store, provide: Provider = google) {
  const hot = hotCache();
  const pending = new Map<string, Flight>();
  const queue = new Set<() => void>();
  const budgets = new Map<string, { count: number; until: number }>();
  let active = 0,
    pausedUntil = 0,
    sweepAfter = 0,
    writing = 0;

  // Persistence is optional: a slow or failed cache must not occupy a provider
  // slot or withhold a completed translation. The store has no abort contract.
  // Cap real outstanding writes, rather than racing them against deadlines,
  // and skip persistence while saturated. Every result remains in the hot LRU.
  function persist(key: string, text: string) {
    if (writing >= 2) return;
    writing++;
    void Promise.resolve()
      .then(() => store.set(key, text, TTL))
      .catch(() => undefined)
      .finally(() => writing--);
  }

  function charge(viewer: string) {
    const now = Date.now();
    if (now >= sweepAfter) {
      for (const [id, budget] of budgets)
        if (budget.until <= now) budgets.delete(id);
      sweepAfter = now + 60_000;
    }
    const entry = budgets.get(viewer);
    if (entry && entry.until > now) {
      if (entry.count >= 24)
        throw new Unavailable(Math.ceil((entry.until - now) / 1000));
      entry.count++;
    } else {
      if (!entry && budgets.size >= 1024) throw new Unavailable(BUSY_RETRY);
      budgets.set(viewer, { count: 1, until: now + 60000 });
    }
  }

  function checkProvider(signal: AbortSignal) {
    signal.throwIfAborted();
    const remaining = pausedUntil - Date.now();
    if (remaining > 0) throw new Unavailable(Math.ceil(remaining / 1000));
  }

  async function acquire(signal: AbortSignal) {
    signal.throwIfAborted();
    if (active < 2) {
      active++;
      return;
    }
    await new Promise<void>((resolve, reject) => {
      const admit = () => {
        signal.removeEventListener('abort', cancel);
        resolve();
      };
      const cancel = () => {
        queue.delete(admit);
        reject(signal.reason);
      };
      queue.add(admit);
      signal.addEventListener('abort', cancel, { once: true });
    });
  }

  function release() {
    const next = queue.values().next().value;
    if (next) {
      queue.delete(next);
      next();
    } else active--;
  }

  function joinPreview(key: string, signal: AbortSignal) {
    const flight = pending.get(key);
    if (!flight || flight.controller.signal.aborted) return undefined;
    if (flight.waiters.size >= 256) return { kind: 'busy' } as const;
    const controller = new AbortController();
    const result = subscribe(
      flight,
      AbortSignal.any([signal, controller.signal])
    ).then<Outcome, Outcome>(
      (text) => ({ text }),
      (error) => ({ error })
    );
    return {
      kind: 'joined',
      result,
      cancel: () => controller.abort(),
    } as const;
  }

  async function run(
    input: string,
    to: string,
    key: string,
    flight: Flight,
    prefix?: { input: string; key: string }
  ) {
    const { signal } = flight.controller;
    // Subscribe before the first SQL await: a preview viewer may leave while
    // the full request is checking its cache. A full cache hit cancels the
    // subscription immediately.
    let joined =
      prefix && hot.get(prefix.key) === undefined
        ? joinPreview(prefix.key, signal)
        : undefined;
    let output = '';
    let acquired = false;

    // A single valid prefix consumption advances the input exactly once.
    function reuse(value: string | undefined) {
      if (
        prefix &&
        !output &&
        typeof value === 'string' &&
        value.trim() &&
        value.length < MAX_RESULT
      ) {
        output = value;
        hot.set(prefix.key, value);
        input = input.slice(prefix.input.length);
        return true;
      }
      return false;
    }

    function hasPendingPreview() {
      signal.throwIfAborted();
      if (!prefix || output || reuse(hot.get(prefix.key))) return false;
      joined ??= joinPreview(prefix.key, signal);
      return joined !== undefined;
    }

    async function awaitPreview() {
      while (hasPendingPreview()) {
        if (joined?.kind !== 'joined') throw new Unavailable(BUSY_RETRY);
        const current = joined;
        joined = undefined;
        try {
          const outcome = await current.result;
          signal.throwIfAborted();
          if ('text' in outcome && reuse(outcome.text)) return;
          // Failed previews can fall back to full translation, subject to
          // cooldown and deadline. Recheck in case a new preview has begun.
        } finally {
          current.cancel();
        }
      }
    }

    try {
      const cached = await store.get(key).catch(() => undefined);
      signal.throwIfAborted();
      if (
        typeof cached === 'string' &&
        cached.length &&
        cached.length <= MAX_RESULT
      ) {
        hot.set(key, cached);
        return cached;
      }
      if (prefix) {
        // An expanded review may already have a translated preview. Reuse it
        // and submit only unread text, including across concurrent viewers.
        await awaitPreview();
        if (!output) {
          const stored = await store.get(prefix.key).catch(() => undefined);
          signal.throwIfAborted();
          // A preview may start or finish while this SQL read is pending.
          if (!reuse(stored)) await awaitPreview();
        }
      }

      while (true) {
        if (hasPendingPreview()) {
          await awaitPreview();
          continue;
        }
        await acquire(signal);
        acquired = true;
        // A preview may also appear while the full job waits for capacity.
        // Revalidate with no intervening await before starting the provider.
        // If another flight now owns the prefix, release capacity before
        // waiting, even when that preview is itself waiting in the queue.
        if (hasPendingPreview()) {
          release();
          acquired = false;
          await awaitPreview();
          continue;
        }
        break;
      }
      checkProvider(signal);
      charge(flight.owner);
      for (const part of chunks(input)) {
        checkProvider(signal);
        const body = part.trim();
        if (!body) {
          output += part;
          continue;
        }
        let translated: string;
        try {
          translated = (await provide(body, to, signal)).trim();
        } catch (error) {
          signal.throwIfAborted();
          // Do not pass through transport details (including the IP or URL).
          const status = (error as { status?: number } | null)?.status;
          const retry = status === 429 ? 60 : status && status >= 500 ? 3 : 0;
          if (retry)
            pausedUntil = Math.max(pausedUntil, Date.now() + retry * 1000);
          throw new Unavailable(retry || undefined);
        }
        signal.throwIfAborted();
        if (!translated || translated.length + output.length > MAX_RESULT)
          throw new Unavailable();
        const start = part.indexOf(body);
        output +=
          part.slice(0, start) + translated + part.slice(start + body.length);
      }
      if (output.length > MAX_RESULT || !output.trim()) throw new Unavailable();
      hot.set(key, output);
      persist(key, output);
      return output;
    } finally {
      if (joined?.kind === 'joined') joined.cancel();
      if (acquired) release();
    }
  }

  function subscribe(flight: Flight, signal?: AbortSignal) {
    signal?.throwIfAborted();
    if (flight.controller.signal.aborted || flight.waiters.size >= 256)
      throw new Unavailable(BUSY_RETRY);
    return new Promise<string>((resolve, reject) => {
      const deliver = (result: Outcome) => {
        signal?.removeEventListener('abort', abandon);
        flight.waiters.delete(deliver);
        if ('error' in result) reject(result.error);
        else resolve(result.text);
      };
      const abandon = () => {
        deliver({ error: signal!.reason });
        if (!flight.waiters.size) flight.controller.abort(new Unavailable());
      };
      flight.waiters.add(deliver);
      signal?.addEventListener('abort', abandon, { once: true });
    });
  }

  // The route supplies only a server-resolved public review and its revision.
  // Viewer identity is local admission state, never a cache key or provider input.
  return async (
    text: string,
    { revision, language, preview }: Options,
    { viewer, signal }: Context = { viewer: 'default' }
  ) => {
    signal?.throwIfAborted();
    if (!text.length || (!preview && text.length > MAX_INPUT))
      throw new Unavailable();
    const prefixInput = previewOf(text);
    const input = preview ? prefixInput : text;
    // A new short-key version is required because the preview boundary can
    // now move to a complete word. Existing full translations remain valid.
    const prefixKey = ['v3', revision, language, 'short'].join(':');
    const key =
      input.length < text.length
        ? prefixKey
        : ['v2', revision, language, 'full'].join(':');
    const boundary = prefixInput.length;
    // Previewing an unbroken word, URL, CJK text or emoji sequence may need a
    // hard cut. Do not concatenate two translations across an unsafe boundary.
    const safeBoundary =
      /\s/u.test(text[boundary] ?? '') || /\s/u.test(text[boundary - 1] ?? '');
    const prefix =
      !preview && boundary < text.length && safeBoundary
        ? { input: prefixInput, key: prefixKey }
        : undefined;
    const cached = hot.get(key);
    if (cached !== undefined) return cached;
    let existing = pending.get(key);
    if (!existing) {
      if (
        pending.size >= 12 ||
        [...pending.values()].filter((f) => f.owner === viewer).length >= 4
      )
        throw new Unavailable(BUSY_RETRY);
      const flight: Flight = {
        owner: viewer,
        controller: new AbortController(),
        waiters: new Set(),
      };
      pending.set(key, flight);
      const notify = (outcome: Outcome) => {
        for (const waiter of flight.waiters) waiter(outcome);
      };
      const deadline = setTimeout(
        () => flight.controller.abort(new Unavailable(BUSY_RETRY)),
        JOB_MS
      );
      deadline.unref();
      const stop = () => notify({ error: flight.controller.signal.reason });
      flight.controller.signal.addEventListener('abort', stop, { once: true });
      const finish = (result: Outcome) => {
        clearTimeout(deadline);
        flight.controller.signal.removeEventListener('abort', stop);
        pending.delete(key);
        notify(result);
      };
      // Do not free this slot until the underlying I/O settles, even on abort.
      void run(input, language, key, flight, prefix).then(
        (value) => finish({ text: value }),
        (error) => finish({ error })
      );
      existing = flight;
    }
    return subscribe(existing, signal);
  };
}
