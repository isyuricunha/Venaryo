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
