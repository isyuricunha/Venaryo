import { expect, it, vi } from 'vitest';
import {
  reviewPageLoader,
  pageWeight,
  ReviewsUnavailable,
  type PageEntry,
} from './review-pages.js';

const q = { kind: 'movie', source: 'trakt', id: '1', page: 1 } as const;
const empty = { items: [], more: false };
function fixture() {
  let clock = 100000;
  const values = new Map<string, { value: PageEntry; until: number }>();
  const load = reviewPageLoader(
    {
      async get(key) {
        const found = values.get(key);
        return found && found.until > clock ? found.value : undefined;
      },
      async set(key, value, ttl) {
        values.set(key, { value, until: clock + ttl * 1000 });
      },
    },
    () => clock
  );
  return {
    load,
    tick: (ms: number) => {
      clock += ms;
    },
  };
}

it('coalesces a cold burst and retains empty results only briefly', async () => {
  const { load, tick } = fixture();
  const get = vi.fn(async () => empty);
  await Promise.all(Array.from({ length: 100 }, () => load(q, 'server', get)));
  expect(get).toHaveBeenCalledTimes(1);
  tick(179999);
  await load(q, 'server', get);
  expect(get).toHaveBeenCalledTimes(1);
  tick(1);
  await load(q, 'server', get);
  expect(get).toHaveBeenCalledTimes(2);
});

it('respects provider Retry-After across titles without blocking other credentials or sources', async () => {
  const { load, tick } = fixture();
  const busy = vi.fn(async () => {
    throw new ReviewsUnavailable(20, true);
  });
  const ok = vi.fn(async () => empty);
  await expect(load(q, 'key-a', busy)).rejects.toMatchObject({
    retryAfter: 20,
  });
  tick(4000);
  await expect(load({ ...q, id: '2' }, 'key-a', ok)).rejects.toMatchObject({
    retryAfter: 16,
  });
  await load(q, 'key-b', ok);
  await load({ ...q, source: 'tmdb' }, 'key-a', ok);
  expect(ok).toHaveBeenCalledTimes(2);
  tick(16000);
  await load(q, 'key-a', ok);
  expect(busy).toHaveBeenCalledTimes(1);
  expect(ok).toHaveBeenCalledTimes(3);
});

it('does not cache transient failures as no reviews or poison other pages', async () => {
  const { load, tick } = fixture();
  const broken = vi.fn(async () => {
    throw Error('network');
  });
  const ok = vi.fn(async () => empty);
  await expect(load(q, 'server', broken)).rejects.toBeInstanceOf(
    ReviewsUnavailable
  );
  await expect(load(q, 'server', ok)).rejects.toMatchObject({ retryAfter: 5 });
  await load({ ...q, page: 2 }, 'server', ok);
  tick(5000);
  await load(q, 'server', ok);
  expect(ok).toHaveBeenCalledTimes(2);
});

it('limits distinct work without refusing an identical in-flight page or another provider', async () => {
  const { load } = fixture();
  let release!: (value: typeof empty) => void;
  const deferred = new Promise<typeof empty>((resolve) => {
    release = resolve;
  });
  const get = vi.fn(() => deferred);
  const active = Array.from({ length: 6 }, (_, i) =>
    load({ ...q, id: String(i + 1) }, 'server', get)
  );
  const same = load(q, 'server', get);
  await expect(load({ ...q, id: '7' }, 'server', get)).rejects.toMatchObject({
    retryAfter: 2,
  });
  await load({ ...q, source: 'anilist' }, 'server', async () => empty);
  release(empty);
  await Promise.all([...active, same]);
  expect(get).toHaveBeenCalledTimes(6);
  await load({ ...q, id: '7' }, 'server', get);
  expect(get).toHaveBeenCalledTimes(7);
});

it('charges occupied text and never admits unbounded zero-weight entries', () => {
  expect(pageWeight({ page: empty })).toBeGreaterThan(0);
  const item = {
    id: '1',
    text: 'á'.repeat(4000),
    author: 'Ana',
    revision: 'a'.repeat(64),
    timestamp: 0,
    rating: null,
    spoiler: false,
    source: 'trakt' as const,
  };
  expect(pageWeight({ page: { items: [item], more: false } })).toBeGreaterThan(
    8000
  );
});

it('cannot overwrite a longer provider cooldown with a concurrent shorter response', async () => {
  const { load, tick } = fixture();
  let rejectA!: (reason: unknown) => void, rejectB!: (reason: unknown) => void;
  const a = new Promise<typeof empty>((_, reject) => {
    rejectA = reject;
  });
  const b = new Promise<typeof empty>((_, reject) => {
    rejectB = reject;
  });
  const first = load(q, 'server', () => a);
  const second = load({ ...q, page: 2 }, 'server', () => b);
  rejectA(new ReviewsUnavailable(30, true));
  await expect(first).rejects.toMatchObject({ retryAfter: 30 });
  tick(1000);
  rejectB(new ReviewsUnavailable(5, true));
  await expect(second).rejects.toMatchObject({ retryAfter: 29 });
  await expect(
    load({ ...q, page: 3 }, 'server', async () => empty)
  ).rejects.toMatchObject({ retryAfter: 29 });
});
