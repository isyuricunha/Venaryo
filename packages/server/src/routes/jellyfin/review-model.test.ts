import { expect, it } from 'vitest';
import {
  animeReviewRequest,
  parseReviews,
  reviewQuery,
  type ReviewSource,
} from './review-model.js';
const q = (source: ReviewSource) =>
  reviewQuery.parse({ source, id: '1', kind: 'movie', page: '1' });
it('limits title identifiers and pagination to known review providers', () => {
  for (const input of [
    { id: '../a' },
    { id: '0' },
    { page: '51' },
    { source: 'other' },
    { kind: 'episode' },
    { source: 'mal', id: '123' },
    { source: 'anilist', id: 'mal:0' },
    { source: 'anilist', id: 'mal:abc' },
    { source: 'tmdb', id: 'mal:123' },
  ]) {
    expect(
      reviewQuery.safeParse({
        kind: 'movie',
        source: 'tmdb',
        page: '1',
        id: '1',
        ...input,
      }).success
    ).toBe(false);
  }
});
it('filters out Trakt shouts, missing review flags and malformed rows', () => {
  const row = {
    id: 3,
    user: { username: 'name' },
    comment: '[spoiler]Ending[/spoiler]',
    spoiler: false,
    created_at: '2026-01-01',
  };
  const page = parseReviews(
    q('trakt'),
    [row, null, { ...row, review: false }, { ...row, review: true }],
    3
  );
  expect(page.more).toBe(true);
  expect(page.items).toMatchObject([
    { text: 'Ending', spoiler: true, author: 'name' },
  ]);
});
it('converts AniList scores and dates and detects inline spoilers', () => {
  const page = parseReviews(q('anilist'), {
    data: {
      Media: {
        reviews: {
          pageInfo: { hasNextPage: false },
          nodes: [
            {
              id: 2,
              private: false,
              body: '~!secret!~',
              score: 85,
              createdAt: 12,
              user: { name: 'N' },
            },
          ],
        },
      },
    },
  });
  expect(page.items).toMatchObject([
    { text: 'secret', spoiler: true, rating: 8.5, timestamp: 12000 },
  ]);
});
it('uses exactly one AniList filter and keeps MAL and native cache keys distinct', () => {
  const direct = q('anilist');
  const mapped = reviewQuery.parse({ ...direct, id: 'mal:1', page: '2' });
  expect(mapped.id).not.toBe(direct.id);
  expect(animeReviewRequest(mapped.id, mapped.page).variables).toEqual({
    idMal: 1,
    page: 2,
  });
  expect(animeReviewRequest(direct.id, direct.page).variables).toEqual({
    id: 1,
    page: 1,
  });
  expect(() => parseReviews(mapped, {})).toThrow();
});
it('handles unrated TMDB reviews and invalidates translations after edits', () => {
  const read = (content: string) =>
    parseReviews(q('tmdb'), {
      total_pages: 1,
      results: [
        {
          id: 'a',
          content,
          author: 'Sam',
          created_at: '2026-02-01',
          author_details: { rating: null },
        },
      ],
    }).items[0]!;
  expect(read('<b>First</b>')).toMatchObject({ text: 'First', rating: null });
  expect(read('First').revision).not.toEqual(read('Second').revision);
});

it('separates AniList missing media from failed GraphQL data and keeps a real zero score', () => {
  const query = q('anilist');
  expect(parseReviews(query, { data: { Media: null } })).toEqual({
    items: [],
    more: false,
  });
  expect(() =>
    parseReviews(query, {
      data: { Media: null },
      errors: [{ message: 'temporarily unavailable' }],
    })
  ).toThrow();
  const page = parseReviews(query, {
    data: {
      Media: {
        reviews: {
          pageInfo: { hasNextPage: false },
          nodes: [
            {
              id: 2,
              private: false,
              body: 'A review',
              score: 0,
              createdAt: 1e100,
              user: null,
            },
          ],
        },
      },
    },
  });
  expect(page.items[0]).toMatchObject({ author: '', rating: 0, timestamp: 0 });
});

it('refuses invalid page envelopes without caching them as empty pages', () => {
  expect(() =>
    parseReviews(q('tmdb'), { results: [], total_pages: -1 })
  ).toThrow();
  expect(() => parseReviews(q('trakt'), Array.from({ length: 51 }))).toThrow();
});

it('drops unpublished AniList reviews and distinguishes a missing title from nested GraphQL errors', () => {
  const query = q('anilist');
  expect(animeReviewRequest('1', 1).query).toContain('private');
  const result = (error: unknown) => ({
    data: { Media: null },
    errors: [error],
  });
  expect(parseReviews(query, result({ status: 404, path: ['Media'] }))).toEqual(
    { items: [], more: false }
  );
  expect(() =>
    parseReviews(query, result({ status: 404, path: ['Media', 'reviews'] }))
  ).toThrow();
  expect(() => parseReviews(query, result({ status: 403 }))).toThrow();
  const row = { id: 1, body: 'Text', createdAt: 1 };
  const page = parseReviews(query, {
    data: {
      Media: {
        reviews: {
          pageInfo: { hasNextPage: false },
          nodes: [
            { ...row, private: true },
            { ...row, id: 2, private: false },
            { ...row, id: 3, private: null },
            { ...row, id: 4 },
            { ...row, id: 5, private: 'false' },
          ],
        },
      },
    },
  });
  expect(page.items.map((r) => r.id)).toEqual(['2']);
});

it('uses the modern Trakt author rating when the legacy value is absent, and skips an oversized sibling', () => {
  const row = {
    id: 1,
    created_at: '2026-01-01',
    review: true,
    spoiler: false,
    comment: 'Sample',
    user: { username: 'Name' },
    user_stats: { rating: 7 },
  };
  const parsed = parseReviews(q('trakt'), [
    { ...row, id: 2, comment: 'x'.repeat(65537) },
    row,
  ]);
  expect(parsed.items).toHaveLength(1);
  expect(parsed.items[0]).toMatchObject({ id: '1', rating: 7 });
});
