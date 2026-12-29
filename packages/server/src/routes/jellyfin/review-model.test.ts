import { expect, it } from 'vitest';
import {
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
    { source: 'mal', id: 'tt1234567' },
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
it('keeps MyAnimeList spoiler flags and disallows a missing provider response', () => {
  expect(
    parseReviews(q('mal'), {
      pagination: { has_next_page: false },
      data: [
        {
          mal_id: 2,
          review: 'review',
          date: '2026-02-01',
          is_spoiler: true,
          user: { username: 'N' },
        },
      ],
    }).items[0]?.spoiler
  ).toBe(true);
  expect(() => parseReviews(q('mal'), {})).toThrow();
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
