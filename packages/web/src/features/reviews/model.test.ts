/* eslint-disable lingui/no-unlocalized-strings -- test fixtures and assertions */
import { makeTranslationQueue, reviewPreview } from './reading';
import assert from 'node:assert/strict';
import test from 'node:test';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import {
  reviewTargets,
  reviewList,
  reviewPageEnabled,
  translationLanguage,
  type Review,
} from './model';

test('only looks up supported titles and enabled providers by their own IDs', () => {
  const item = {
    ProviderIds: {
      Imdb: 'tt1234567',
      Tmdb: '10',
      Trakt: '29',
      MyAnimeList: '22',
      AniList: '30',
    },
  };
  assert.deepEqual(reviewTargets({ ...item, Type: 'Episode' }, true), []);
  assert.deepEqual(reviewTargets({ ...item, Type: 'Movie' }, false), [
    { kind: 'movie', source: 'tmdb', id: '10' },
    { kind: 'movie', source: 'anilist', id: '30' },
  ]);
  assert.equal(reviewTargets({ ...item, Type: 'Movie' }, true)[1]?.id, '29');
  assert.deepEqual(
    reviewTargets(
      { Type: 'Movie', ProviderIds: { Tmdb: '', Imdb: 'tt1234567' } },
      true
    ).map((t) => t.id),
    ['tt1234567', 'tt1234567']
  );
});
test('selected anime season supersedes general anime IDs only for the right series', () => {
  const item = {
    Id: 's',
    Type: 'Series' as const,
    ProviderIds: { MyAnimeList: '21', AniList: '40' },
  };
  const season = { SeriesId: 's', ProviderIds: { AniList: '56' } };
  assert.deepEqual(reviewTargets(item, false, season), [
    { kind: 'series', source: 'anilist', id: '56' },
  ]);
  assert.deepEqual(
    reviewTargets(item, false, { ...season, SeriesId: 'other' }),
    [{ kind: 'series', source: 'anilist', id: '40' }]
  );
  assert.deepEqual(
    reviewTargets(item, false, {
      SeriesId: 's',
      ProviderIds: { MyAnimeList: '52991' },
    }),
    [{ kind: 'series', source: 'anilist', id: 'mal:52991' }]
  );
});
test('MAL-only films use AniList even if the native ID is invalid', () => {
  assert.deepEqual(
    reviewTargets(
      { Type: 'Movie', ProviderIds: { MyAnimeList: '32281', AniList: '0' } },
      false
    ),
    [{ kind: 'movie', source: 'anilist', id: 'mal:32281' }]
  );
});
test('deduplicates across pages but not sources, retains the origin page for translations', () => {
  const a: Review = {
    id: '7',
    source: 'tmdb',
    timestamp: 10,
    text: 'first',
    rating: null,
    spoiler: false,
    author: 'User',
    revision: '1',
  };
  const b: Review = { ...a, id: '8', timestamp: 30 };
  const c: Review = { ...a, source: 'anilist', timestamp: 20 };
  const pages = [
    { items: [a, b], more: true },
    { items: [a], more: false },
    undefined,
    { items: [c], more: false },
  ];
  assert.deepEqual(
    reviewList(pages, false).map((r) => r.item),
    [a, c, b]
  );
  assert.deepEqual(
    reviewList(pages, true).map((r) => r.index),
    [0, 3, 0]
  );
});
test('a duplicate near the top of a later page cannot move a previously read review or its translation target', () => {
  const row: Review = {
    id: 'a',
    source: 'tmdb',
    author: 'Reader',
    text: 'Fixture',
    revision: 'r',
    timestamp: 0,
    rating: null,
    spoiler: false,
  };
  const second: Review = { ...row, id: 'b' };
  const pages = [
    { items: [row, second], more: true },
    { items: [second], more: false },
  ];
  assert.deepEqual(
    reviewList(pages, false).map(({ item, index }) => [item.id, index]),
    [
      ['a', 0],
      ['b', 0],
    ]
  );
});

test('maps regional interface languages to translation targets', () => {
  assert.equal(translationLanguage('pt-BR'), 'pt');
  assert.equal(translationLanguage('zh-Hans'), 'zh-CN');
  assert.equal(translationLanguage('nb-NO'), 'no');
});
test('previews cut at 450 complete Unicode code points, not code units', () => {
  const text = '🍿'.repeat(450);
  assert.deepEqual(reviewPreview(text), { text, clipped: false });
  assert.deepEqual(reviewPreview(text + 'x'), { text, clipped: true });
  assert.deepEqual(reviewPreview('tiny'), { text: 'tiny', clipped: false });
});

test('translation dispatch is bounded; closing a pending review never calls the network', async () => {
  const queue = makeTranslationQueue();
  let inFlight = 0,
    peak = 0;
  const entered: number[] = [];
  const releases = new Map<number, () => void>();
  const controllers = Array.from({ length: 8 }, () => new AbortController());
  const jobs = controllers.map((c, i) =>
    queue(c.signal, async () => {
      entered.push(i);
      peak = Math.max(peak, ++inFlight);
      try {
        await new Promise<void>((resolve) => releases.set(i, resolve));
        if (i === 3) throw Error('upstream');
        return i;
      } finally {
        inFlight--;
      }
    })
  );
  const done = Promise.allSettled(jobs);
  assert.deepEqual(entered, [0, 1]);
  controllers[2]!.abort();
  // Remove one waiter even after the previous job has signalled admission.
  releases.get(0)!();
  controllers[4]!.abort();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(entered, [0, 1, 3]);
  for (const i of [1, 3, 5, 6, 7]) {
    releases.get(i)!();
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  assert.equal(peak, 2);
  assert.deepEqual(entered, [0, 1, 3, 5, 6, 7]);
  const results = await done;
  assert.deepEqual(
    results.map((r) => r.status),
    [
      'fulfilled',
      'fulfilled',
      'rejected',
      'rejected',
      'rejected',
      'fulfilled',
      'fulfilled',
      'fulfilled',
    ]
  );
  assert.equal(await queue(new AbortController().signal, async () => 9), 9);
});

test('a failed review page stays idle when switching filters and reopening until explicitly retried', async () => {
  const client = new QueryClient();
  let calls = 0;
  const options = (filter: string) => ({
    queryKey: ['reviews', 'tmdb', '10', 1],
    queryFn: async () => {
      if (++calls === 1) throw Error('503 Retry-After: 60');
      return { items: [], more: false };
    },
    enabled: (q: { state: { status: 'pending' | 'error' | 'success' } }) =>
      reviewPageEnabled(filter, 'tmdb', q.state.status),
    retry: false as const,
    retryOnMount: false as const,
    staleTime: 15 * 60_000,
  });
  const observer = new QueryObserver(client, options('all'));
  const unsubscribe = observer.subscribe(() => undefined);
  try {
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(observer.getCurrentResult().status, 'error');
    assert.equal(calls, 1);
    observer.setOptions(options('trakt'));
    observer.setOptions(options('all'));
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(calls, 1);
    unsubscribe();
    const reopened = new QueryObserver(client, options('all'));
    const close = reopened.subscribe(() => undefined);
    try {
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.equal(calls, 1);
      await reopened.refetch(); // Only an explicit action may retry an error.
      assert.equal(calls, 2);
      assert.equal(reopened.getCurrentResult().status, 'success');
    } finally {
      close();
    }
  } finally {
    unsubscribe();
    client.clear();
  }
});
