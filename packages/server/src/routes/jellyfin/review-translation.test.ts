import { afterEach, it, expect, vi } from 'vitest';
import {
  chunks,
  reviewTranslator,
  reviewTranslationRetryAfter,
  translationOptions,
} from './review-translation.js';
const opts = translationOptions.parse({
  revision: 'a'.repeat(64),
  language: 'pt',
  preview: true,
});
const option = (i: number) => ({
  ...opts,
  revision: i.toString(16).padStart(64, '0'),
});
const store = () => ({
  get: vi.fn(async (_key: string): Promise<string | undefined> => undefined),
  set: vi.fn(async (_key: string, _value: string, _ttl: number) => {}),
});
afterEach(() => {
  vi.useRealTimers();
});

it('bounds UTF-16 chunks, preserves emoji and does not insert line breaks at the boundaries', async () => {
  const text = 'a'.repeat(3999) + '🌊' + '\n    word'.repeat(800);
  const parts = chunks(text);
  expect(parts.join('')).toBe(text);
  expect(parts.every((p) => p.length <= 4000 && p.isWellFormed())).toBe(true);
  expect(
    await reviewTranslator(store(), async (s) => s)(text, {
      ...opts,
      preview: false,
    })
  ).toBe(text);
});

it('coalesces the SQL read, provider call and write before servicing 64 cold and 64 hot viewers', async () => {
  const cache = store();
  const provider = vi.fn(async (s: string) => s);
  const translate = reviewTranslator(cache, provider);
  const burst = () =>
    Promise.all(
      Array.from({ length: 64 }, (_, i) =>
        translate('A public review', opts, { viewer: 'profile-' + i })
      )
    );
  expect(new Set([...(await burst()), ...(await burst())])).toEqual(
    new Set(['A public review'])
  );
  expect(cache.get).toHaveBeenCalledTimes(1);
  expect(cache.set).toHaveBeenCalledTimes(1);
  expect(cache.set.mock.calls[0]![2]).toBe(86400);
  expect(provider).toHaveBeenCalledTimes(1);
  expect(provider.mock.calls[0]).toEqual([
    'A public review',
    'pt',
    expect.any(AbortSignal),
  ]);
  expect(cache.get.mock.calls[0]![0]).not.toContain('profile-');
  expect(
    translationOptions.parse({ ...opts, text: 'not a verified review' })
  ).toEqual(opts);
});

it('bounds hot entries by lifetime, count and weight without re-translating persistent results', async () => {
  vi.useFakeTimers();
  for (const [number, size] of [
    [257, 1],
    [9, 80000],
  ] as const) {
    const cache = store();
    cache.get.mockResolvedValue('x'.repeat(size));
    const provider = vi.fn(async (s: string) => s);
    const translate = reviewTranslator(cache, provider);
    for (let i = 0; i < number; i++) await translate('review', option(i));
    await translate('review', option(number - 1));
    expect(cache.get).toHaveBeenCalledTimes(number);
    await translate('review', option(0));
    expect(cache.get).toHaveBeenCalledTimes(number + 1);
    vi.advanceTimersByTime(299999);
    await translate('review', option(0));
    expect(cache.get).toHaveBeenCalledTimes(number + 1);
    vi.advanceTimersByTime(1);
    await translate('review', option(0));
    expect(cache.get).toHaveBeenCalledTimes(number + 2);
    expect(provider).not.toHaveBeenCalled();
  }
});

it('uses 450 code points, shares a complete short review and separates revisions, languages and full output', async () => {
  const provider = vi.fn(async (s: string) => s),
    translate = reviewTranslator(store(), provider);
  const short = '🌊'.repeat(420);
  expect(await translate(short, opts)).toBe(short);
  expect(await translate(short, { ...opts, preview: false })).toBe(short);
  expect(provider).toHaveBeenCalledTimes(1);
  const long = '🌊'.repeat(500),
    next = option(2);
  expect(await translate(long, next)).toBe('🌊'.repeat(450));
  expect(await translate(long, { ...next, preview: false })).toBe(long);
  expect(await translate(long, { ...next, language: 'en' })).toBe(
    '🌊'.repeat(450)
  );
  await expect(
    translate('x'.repeat(24001), { ...opts, preview: false })
  ).rejects.toThrow();
  expect(provider).toHaveBeenCalledTimes(4);
});

it('translates only unread text after expanding a long review, including after restarting the service', async () => {
  const persisted = new Map<string, string>();
  const cache = {
    get: vi.fn(async (key: string) => persisted.get(key)),
    set: vi.fn(async (key: string, value: string, _ttl: number) => {
      persisted.set(key, value);
    }),
  };
  const provider = vi.fn(async (s: string) => s.toUpperCase());
  const text = 'public review '.repeat(500).trim();
  const first = reviewTranslator(cache, provider);
  const prefix = await first(text, opts);
  expect(prefix.length).toBeLessThanOrEqual(450);
  expect(prefix.endsWith(' ')).toBe(false);
  expect(text[prefix.length]).toBe(' ');
  expect(provider).toHaveBeenCalledTimes(1);
  expect(provider.mock.calls[0]![0]).toBe(text.slice(0, prefix.length));
  await vi.waitFor(() => expect(persisted.size).toBe(1));

  const restarted = reviewTranslator(cache, provider);
  const full = { ...opts, preview: false };
  expect(await restarted(text, full)).toBe(text.toUpperCase());
  const tail = provider.mock.calls.slice(1).map(([part]) => part);
  expect(tail.join(' ').replaceAll(/\s+/g, ' ')).toBe(
    text.slice(prefix.length).trim().replaceAll(/\s+/g, ' ')
  );
  expect(await restarted(text, full)).toBe(text.toUpperCase());
  expect(await restarted(text, opts)).toBe(prefix);
  expect(provider).toHaveBeenCalledTimes(tail.length + 1);
});

it('coalesces an in-flight preview across viewers without blocking a provider slot or losing the surviving reader', async () => {
  const cache = store();
  const release = Promise.withResolvers<void>();
  const previewReader = new AbortController();
  const fullReader = new AbortController();
  const text = 'public review '.repeat(500).trim();
  const provider = vi.fn(
    async (s: string, _to: string, signal: AbortSignal) => {
      if (provider.mock.calls.length === 1) await release.promise;
      signal.throwIfAborted();
      return s.toUpperCase();
    }
  );
  const translate = reviewTranslator(cache, provider);
  const prefix = translate(text, opts, {
    viewer: 'preview',
    signal: previewReader.signal,
  });
  await vi.waitFor(() => expect(provider).toHaveBeenCalledTimes(1));
  const previewInput = provider.mock.calls[0]![0];
  const full = translate(
    text,
    { ...opts, preview: false },
    { viewer: 'full', signal: fullReader.signal }
  );
  // The full job should subscribe to the existing preview, not occupy the
  // second provider slot or start a separate read of that prefix.
  await vi.waitFor(() => expect(cache.get).toHaveBeenCalledTimes(2));
  expect(await translate('unrelated', option(9), { viewer: 'third' })).toBe(
    'UNRELATED'
  );
  expect(provider).toHaveBeenCalledTimes(2);
  previewReader.abort();
  await expect(prefix).rejects.toMatchObject({ name: 'AbortError' });
  expect(provider.mock.calls[0]![2].aborted).toBe(false);
  release.resolve();
  expect(await full).toBe(text.toUpperCase());
  const requests = provider.mock.calls.slice(2).map(([part]) => part);
  expect(requests.join(' ').replaceAll(/\s+/g, ' ')).toBe(
    text.slice(previewInput.length).trim().replaceAll(/\s+/g, ' ')
  );
});

it('joins a preview that starts during the full job’s deferred SQL prefix read', async () => {
  const cache = store();
  const prefixCache = Promise.withResolvers<string | undefined>();
  let firstPrefix = true;
  cache.get.mockImplementation((key) => {
    if (key.endsWith(':short') && firstPrefix) {
      firstPrefix = false;
      return prefixCache.promise;
    }
    return Promise.resolve(undefined);
  });
  const text = 'public review '.repeat(200).trim();
  const release = Promise.withResolvers<void>();
  const previewReader = new AbortController();
  const provider = vi.fn(
    async (s: string, _to: string, signal: AbortSignal) => {
      if (provider.mock.calls.length === 1) await release.promise;
      signal.throwIfAborted();
      return s.toUpperCase();
    }
  );
  const translate = reviewTranslator(cache, provider);
  const full = translate(text, { ...opts, preview: false }, { viewer: 'full' });
  await vi.waitFor(() => expect(firstPrefix).toBe(false));
  const preview = translate(text, opts, {
    viewer: 'preview',
    signal: previewReader.signal,
  });
  await vi.waitFor(() => expect(provider).toHaveBeenCalledTimes(1));
  const prefixInput = provider.mock.calls[0]![0];
  prefixCache.resolve(undefined);
  // A separate event-loop turn ensures that the SQL miss has been consumed.
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(await translate('unrelated', option(44))).toBe('UNRELATED');
  expect(provider).toHaveBeenCalledTimes(2);
  previewReader.abort();
  await expect(preview).rejects.toMatchObject({ name: 'AbortError' });
  expect(provider.mock.calls[0]![2].aborted).toBe(false);
  release.resolve();
  expect(await full).toBe(text.toUpperCase());
  expect(provider.mock.calls.map(([part]) => part)).toEqual([
    prefixInput,
    'unrelated',
    text.slice(prefixInput.length).trim(),
  ]);
});

it('reuses a preview completed before a deferred SQL miss returns', async () => {
  const cache = store();
  const prefixCache = Promise.withResolvers<string | undefined>();
  let firstPrefix = true;
  cache.get.mockImplementation((key) => {
    if (key.endsWith(':short') && firstPrefix) {
      firstPrefix = false;
      return prefixCache.promise;
    }
    return Promise.resolve(undefined);
  });
  const text = 'public review '.repeat(200).trim();
  const provider = vi.fn(async (s: string) => s.toUpperCase());
  const translate = reviewTranslator(cache, provider);
  const full = translate(text, { ...opts, preview: false }, { viewer: 'full' });
  await vi.waitFor(() => expect(firstPrefix).toBe(false));
  const preview = await translate(text, opts, { viewer: 'preview' });
  prefixCache.resolve(undefined);
  expect(await full).toBe(text.toUpperCase());
  expect(provider.mock.calls.map(([part]) => part)).toEqual([
    text.slice(0, preview.length),
    text.slice(preview.length).trim(),
  ]);
});

it('yields a queued full job’s acquired slot to a later queued preview', async () => {
  const cache = store();
  const first = Promise.withResolvers<void>();
  const second = Promise.withResolvers<void>();
  const prefixRelease = Promise.withResolvers<void>();
  let active = 0;
  let peak = 0;
  const text = 'public review '.repeat(200).trim();
  const provider = vi.fn(async (s: string) => {
    peak = Math.max(peak, ++active);
    try {
      if (s === 'first blocker') await first.promise;
      else if (s === 'second blocker') await second.promise;
      else if (s.length < 450) await prefixRelease.promise;
      return s.toUpperCase();
    } finally {
      active--;
    }
  });
  const translate = reviewTranslator(cache, provider);
  const blockers = [
    translate('first blocker', option(40)),
    translate('second blocker', option(41)),
  ];
  await vi.waitFor(() => expect(provider).toHaveBeenCalledTimes(2));
  const full = translate(text, { ...opts, preview: false }, { viewer: 'full' });
  await vi.waitFor(() => expect(cache.get).toHaveBeenCalledTimes(4));
  await new Promise<void>((resolve) => setImmediate(resolve));
  const preview = translate(text, opts, { viewer: 'preview' });
  await vi.waitFor(() => expect(cache.get).toHaveBeenCalledTimes(5));
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(provider).toHaveBeenCalledTimes(2);
  first.resolve();
  await vi.waitFor(() => expect(provider).toHaveBeenCalledTimes(3));
  const prefixInput = provider.mock.calls[2]![0];
  expect(prefixInput.length).toBeLessThanOrEqual(450);
  expect(text.startsWith(prefixInput)).toBe(true);
  prefixRelease.resolve();
  expect(await preview).toBe(prefixInput.toUpperCase());
  expect(await full).toBe(text.toUpperCase());
  expect(provider.mock.calls.map(([part]) => part)).toEqual([
    'first blocker',
    'second blocker',
    prefixInput,
    text.slice(prefixInput.length).trim(),
  ]);
  expect(peak).toBe(2);
  second.resolve();
  await Promise.all(blockers);
});

it('cancelling a full translation does not stop another profile’s preview', async () => {
  const cache = store();
  const release = Promise.withResolvers<void>();
  const fullReader = new AbortController();
  const text = 'a public review '.repeat(90).trim();
  const provider = vi.fn(
    async (s: string, _to: string, signal: AbortSignal) => {
      await release.promise;
      signal.throwIfAborted();
      return s;
    }
  );
  const translate = reviewTranslator(cache, provider);
  const preview = translate(text, opts, { viewer: 'preview' });
  await vi.waitFor(() => expect(provider).toHaveBeenCalledTimes(1));
  const full = translate(
    text,
    { ...opts, preview: false },
    { viewer: 'full', signal: fullReader.signal }
  );
  await vi.waitFor(() => expect(cache.get).toHaveBeenCalledTimes(2));
  fullReader.abort();
  await expect(full).rejects.toMatchObject({ name: 'AbortError' });
  expect(provider.mock.calls[0]![2].aborted).toBe(false);
  release.resolve();
  await expect(preview).resolves.toBe(provider.mock.calls[0]![0]);
  expect(provider).toHaveBeenCalledTimes(1);
});

it('aborts the shared provider only when the preview and full readers both leave', async () => {
  const cache = store();
  const previewReader = new AbortController();
  const fullReader = new AbortController();
  const text = 'public review '.repeat(90).trim();
  const provider = vi.fn(
    (_s: string, _to: string, signal: AbortSignal) =>
      new Promise<string>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), {
          once: true,
        });
      })
  );
  const translate = reviewTranslator(cache, provider);
  const preview = translate(text, opts, {
    viewer: 'preview',
    signal: previewReader.signal,
  });
  await vi.waitFor(() => expect(provider).toHaveBeenCalledTimes(1));
  const full = translate(
    text,
    { ...opts, preview: false },
    { viewer: 'full', signal: fullReader.signal }
  );
  await vi.waitFor(() => expect(cache.get).toHaveBeenCalledTimes(2));
  previewReader.abort();
  await expect(preview).rejects.toMatchObject({ name: 'AbortError' });
  expect(provider.mock.calls[0]![2].aborted).toBe(false);
  fullReader.abort();
  await expect(full).rejects.toMatchObject({ name: 'AbortError' });
  expect(provider.mock.calls[0]![2].aborted).toBe(true);
  expect(provider).toHaveBeenCalledTimes(1);
  expect(cache.set).not.toHaveBeenCalled();
});

it('falls back to translating the full review if a shared preview fails without a provider cooldown', async () => {
  const cache = store();
  const fail = Promise.withResolvers<string>();
  const text = 'public review '.repeat(80).trim();
  const provider = vi
    .fn(async (s: string) => s)
    .mockImplementationOnce(() => fail.promise);
  const translate = reviewTranslator(cache, provider);
  const preview = translate(text, opts, { viewer: 'preview' }).catch(
    (e: unknown) => e
  );
  await vi.waitFor(() => expect(provider).toHaveBeenCalledTimes(1));
  const full = translate(text, { ...opts, preview: false }, { viewer: 'full' });
  await vi.waitFor(() => expect(cache.get).toHaveBeenCalledTimes(2));
  fail.reject(Error('unavailable'));
  expect(await preview).toMatchObject({ message: 'Translation unavailable' });
  await expect(full).resolves.toBe(text);
  expect(provider).toHaveBeenCalledTimes(2);
  expect(provider.mock.calls[1]![0]).toBe(text);
});

it('releases an early preview subscription when the full cache returns a complete result', async () => {
  const cache = store();
  const fullCache = Promise.withResolvers<string | undefined>();
  cache.get.mockImplementation((key) =>
    key.endsWith(':full') ? fullCache.promise : Promise.resolve(undefined)
  );
  const previewReader = new AbortController();
  const provider = vi.fn(
    (_s: string, _to: string, signal: AbortSignal) =>
      new Promise<string>((_resolve, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason), {
          once: true,
        })
      )
  );
  const text = 'public review '.repeat(80).trim();
  const translate = reviewTranslator(cache, provider);
  const preview = translate(text, opts, {
    viewer: 'preview',
    signal: previewReader.signal,
  });
  await vi.waitFor(() => expect(provider).toHaveBeenCalledTimes(1));
  const full = translate(text, { ...opts, preview: false }, { viewer: 'full' });
  previewReader.abort();
  await expect(preview).rejects.toMatchObject({ name: 'AbortError' });
  expect(provider.mock.calls[0]![2].aborted).toBe(false);
  fullCache.resolve('cached complete result');
  expect(await full).toBe('cached complete result');
  expect(provider.mock.calls[0]![2].aborted).toBe(true);
  expect(provider).toHaveBeenCalledTimes(1);
});

it('honors a shared preview rate limit without submitting the full text again', async () => {
  const cache = store();
  const fail = Promise.withResolvers<string>();
  const provider = vi
    .fn(async (s: string) => s)
    .mockImplementationOnce(() => fail.promise);
  const text = 'public review '.repeat(80).trim();
  const translate = reviewTranslator(cache, provider);
  const preview = translate(text, opts, { viewer: 'preview' }).catch(
    (e: unknown) => e
  );
  await vi.waitFor(() => expect(provider).toHaveBeenCalledTimes(1));
  const full = translate(
    text,
    { ...opts, preview: false },
    { viewer: 'full' }
  ).catch((e: unknown) => e);
  fail.reject(Object.assign(Error('rate limited'), { status: 429 }));
  expect(reviewTranslationRetryAfter(await preview)).toBe(60);
  expect(reviewTranslationRetryAfter(await full)).toBe(60);
  expect(provider).toHaveBeenCalledTimes(1);
});

it('never stitches partial words, URLs or unbroken Unicode sequences across an unsafe preview boundary', async () => {
  for (const [i, text] of [
    'x'.repeat(500),
    'intro '.repeat(20) + 'https://fictional.invalid/' + 'abcdef'.repeat(100),
    '漢字'.repeat(300),
    '👩‍💻'.repeat(200),
  ].entries()) {
    const cache = store();
    const provider = vi.fn(async (s: string) =>
      s === text ? 'complete translation' : 'partial translation'
    );
    const translate = reviewTranslator(cache, provider);
    const next = option(i + 80);
    expect(await translate(text, next)).toBe('partial translation');
    expect(provider.mock.calls[0]![0].isWellFormed()).toBe(true);
    expect(await translate(text, { ...next, preview: false })).toBe(
      'complete translation'
    );
    expect(provider).toHaveBeenCalledTimes(2);
    expect(provider.mock.calls[1]![0]).toBe(text);
    expect(cache.get).toHaveBeenCalledTimes(2);
  }
});

it('sanitizes provider errors, enforces a shared 429 cooldown, but serves cached results and permits later retry', async () => {
  vi.useFakeTimers();
  const cache = store(),
    provider = vi.fn(async (s: string) => s),
    translate = reviewTranslator(cache, provider);
  provider.mockRejectedValueOnce(
    Object.assign(Error('private transport details'), { status: 429 })
  );
  const first = await translate('abc', opts).catch((e: unknown) => e);
  expect((first as Error).message).toEqual('Translation unavailable');
  expect(reviewTranslationRetryAfter(first)).toBe(60);
  expect(
    reviewTranslationRetryAfter(
      await translate('abc', opts).catch((e: unknown) => e)
    )
  ).toBe(60);
  expect(cache.set).not.toHaveBeenCalled();
  expect(provider).toHaveBeenCalledTimes(1);
  cache.get.mockResolvedValueOnce('on disk');
  expect(await translate('other', option(1))).toBe('on disk');
  vi.advanceTimersByTime(60001);
  expect(await translate('abc', opts)).toBe('abc');
  expect(provider).toHaveBeenCalledTimes(2);
});

it('limits work to 12 unique jobs across users and two active providers', async () => {
  const gate = Promise.withResolvers<void>(),
    cache = store();
  let active = 0,
    peak = 0;
  const translate = reviewTranslator(cache, async (text) => {
    peak = Math.max(peak, ++active);
    await gate.promise;
    active--;
    return text;
  });
  const requests = Array.from({ length: 12 }, (_, i) =>
    translate('ok', option(i), { viewer: String(Math.floor(i / 4)) })
  );
  await expect(
    translate('later', option(20), { viewer: 'new' })
  ).rejects.toMatchObject({ retryAfter: 3 });
  expect(cache.get).toHaveBeenCalledTimes(12);
  await vi.waitFor(() => expect(active).toBe(2));
  gate.resolve();
  expect(await Promise.all(requests)).toEqual(Array(12).fill('ok'));
  expect(peak).toBe(2);
  expect(await translate('later', option(20), { viewer: 'new' })).toBe('later');
});

it('reserves room for other users and charges only cold upstream jobs to the owner of the work', async () => {
  vi.useFakeTimers();
  const gate = Promise.withResolvers<void>();
  const translate = reviewTranslator(store(), async (s) => {
    await gate.promise;
    return s;
  });
  const first = Array.from({ length: 4 }, (_, i) =>
    translate('ok', option(i), { viewer: 'one' })
  );
  await expect(
    translate('later', option(4), { viewer: 'one' })
  ).rejects.toMatchObject({ retryAfter: 3 });
  const another = translate('another', option(40), { viewer: 'two' });
  gate.resolve();
  await Promise.all([...first, another]);
  for (let i = 4; i < 24; i++)
    await translate('ok', option(i), { viewer: 'one' });
  await expect(
    translate('ok', option(24), { viewer: 'one' })
  ).rejects.toMatchObject({ retryAfter: 60 });
  expect(await translate('ok', option(0), { viewer: 'one' })).toBe('ok');
  expect(await translate('ok', option(24), { viewer: 'two' })).toBe('ok');
  vi.advanceTimersByTime(60001);
  expect(await translate('ok', option(99), { viewer: 'one' })).toBe('ok');
});

it('removes abandoned queued work and aborts active work only after its last subscriber leaves', async () => {
  const cache = store(),
    signals = new Map<string, AbortSignal>(),
    releases = new Map<string, () => void>();
  const translate = reviewTranslator(cache, async (text, _to, signal) => {
    signals.set(text, signal);
    return new Promise<string>((resolve, reject) => {
      releases.set(text, () => resolve(text));
      signal.addEventListener('abort', () => reject(signal.reason), {
        once: true,
      });
    });
  });
  const a = new AbortController(),
    b = new AbortController(),
    c = new AbortController();
  const first = translate('shared', opts, { viewer: 'a', signal: a.signal });
  const second = translate('shared', opts, { viewer: 'b', signal: b.signal });
  const active = translate('active', option(1));
  const queued = translate('queued', option(2), {
    viewer: 'c',
    signal: c.signal,
  });
  await vi.waitFor(() => expect(signals.size).toBe(2));
  a.abort();
  await expect(first).rejects.toMatchObject({ name: 'AbortError' });
  expect(signals.get('shared')!.aborted).toBe(false);
  c.abort();
  await expect(queued).rejects.toMatchObject({ name: 'AbortError' });
  b.abort();
  await expect(second).rejects.toMatchObject({ name: 'AbortError' });
  expect(signals.get('shared')!.aborted).toBe(true);
  releases.get('active')!();
  expect(await active).toBe('active');
  expect(cache.set).toHaveBeenCalledTimes(1);
  expect(signals.has('queued')).toBe(false);
});

it('applies a single deadline across chunks and never publishes partial output', async () => {
  vi.useFakeTimers();
  const cache = store();
  const provider = vi.fn(
    (part: string, _to: string, signal: AbortSignal) =>
      new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => resolve(part), 5500);
        signal.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            reject(signal.reason);
          },
          { once: true }
        );
      })
  );
  const translate = reviewTranslator(cache, provider);
  const result = translate('x'.repeat(12000), {
    ...opts,
    preview: false,
  }).catch((e: unknown) => e);
  await vi.advanceTimersByTimeAsync(15000);
  expect(reviewTranslationRetryAfter(await result)).toBe(3);
  expect(provider).toHaveBeenCalledTimes(3);
  expect(provider.mock.calls[2]![2].aborted).toBe(true);
  expect(cache.set).not.toHaveBeenCalled();
  provider.mockResolvedValueOnce('new');
  expect(await translate('new', option(3))).toBe('new');
});

it('never saves blank or oversized responses, or a stale provider result after cancellation', async () => {
  const cache = store(),
    provider = vi.fn(async (s: string) => s),
    translate = reviewTranslator(cache, provider);
  for (const response of ['  ', 'x'.repeat(96001)]) {
    provider.mockResolvedValueOnce(response);
    await expect(translate('valid', opts)).rejects.toThrow(
      'Translation unavailable'
    );
  }
  const gate = Promise.withResolvers<string>(),
    controller = new AbortController();
  provider.mockImplementationOnce(() => gate.promise);
  const stale = translate('valid', opts, {
    viewer: 'a',
    signal: controller.signal,
  });
  await vi.waitFor(() => expect(provider).toHaveBeenCalledTimes(3));
  controller.abort();
  await expect(stale).rejects.toMatchObject({ name: 'AbortError' });
  gate.resolve('obsolete');
  await new Promise((r) => setImmediate(r));
  expect(cache.set).not.toHaveBeenCalled();
  expect(await translate('valid', opts)).toBe('valid');
});

it('backs off on a provider outage without suppressing known translations', async () => {
  vi.useFakeTimers();
  const cache = store(),
    provider = vi.fn(async (s: string) => s);
  const translate = reviewTranslator(cache, provider);
  expect(await translate('old', option(1))).toBe('old');
  provider.mockRejectedValueOnce(
    Object.assign(Error('unavailable'), { status: 503 })
  );
  await expect(translate('new', option(2))).rejects.toMatchObject({
    retryAfter: 3,
  });
  await expect(translate('next', option(3))).rejects.toMatchObject({
    retryAfter: 3,
  });
  expect(await translate('old', option(1))).toBe('old');
  expect(provider).toHaveBeenCalledTimes(2);
  vi.advanceTimersByTime(3000);
  expect(await translate('next', option(3))).toBe('next');
});

it('returns newly translated text while persistent cache writes hang, without exceeding two real writes', async () => {
  vi.useFakeTimers();
  const cache = store();
  const firstWrite = Promise.withResolvers<void>();
  const secondWrite = Promise.withResolvers<void>();
  cache.set
    .mockImplementationOnce(() => firstWrite.promise)
    .mockImplementationOnce(() => secondWrite.promise);
  const provider = vi.fn(async (s: string) => s);
  const translate = reviewTranslator(cache, provider);

  // All viewers, including first readers, succeed without waiting for SQL.
  const burst = Promise.all(
    [1, 2, 3, 4].map((i) => translate(String(i), option(i)))
  );
  await vi.advanceTimersByTimeAsync(0);
  await expect(burst).resolves.toEqual(['1', '2', '3', '4']);
  expect(cache.set).toHaveBeenCalledTimes(2);
  expect(await translate('3', option(3))).toBe('3');
  // A timer-based timeout must not falsely free a slot while the real write
  // is outstanding. Even well past the provider deadline, new reads work.
  vi.advanceTimersByTime(60_000);
  expect(await translate('5', option(5))).toBe('5');
  expect(cache.set).toHaveBeenCalledTimes(2);
  expect(provider).toHaveBeenCalledTimes(5);

  firstWrite.resolve();
  await vi.advanceTimersByTimeAsync(0);
  expect(await translate('6', option(6))).toBe('6');
  expect(cache.set).toHaveBeenCalledTimes(3);

  secondWrite.reject(Error('persistent cache unavailable'));
  await vi.advanceTimersByTimeAsync(0);
  expect(await translate('7', option(7))).toBe('7');
  expect(cache.set).toHaveBeenCalledTimes(4);
});

it('does not lose a valid translation when cache persistence throws synchronously', async () => {
  const cache = store();
  cache.set.mockImplementationOnce(() => {
    throw Error('cache unavailable');
  });
  const provider = vi.fn(async (s: string) => s);
  const translate = reviewTranslator(cache, provider);
  expect(await translate('public review', opts)).toBe('public review');
  expect(await translate('public review', opts)).toBe('public review');
  expect(cache.set).toHaveBeenCalledTimes(1);
  expect(provider).toHaveBeenCalledTimes(1);
  expect(await translate('other', option(1))).toBe('other');
  expect(cache.set).toHaveBeenCalledTimes(2);
});
