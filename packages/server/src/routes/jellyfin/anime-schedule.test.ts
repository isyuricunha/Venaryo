import { it, expect } from 'vitest';
import { animeSchedule, nearestPremiere } from './anime-schedule.js';

it('keeps zero-only anime numbering and excludes specials on regular shows', () => {
  const meta = { type: 'series', id: 'kitsu:123', videos: [{ season: 0 }] };
  expect(animeSchedule('series', meta)).toEqual({
    anime: true,
    zeroOnly: true,
  });
  expect(animeSchedule('series', { ...meta, id: 'tt1' })).toEqual({
    anime: false,
    zeroOnly: false,
  });
  expect(
    animeSchedule('anime', { ...meta, videos: [{ season: 0 }, { season: 1 }] })
      .zeroOnly
  ).toBe(false);
  expect(
    animeSchedule('series', { ...meta, id: 'tt1', genres: ['Anime'] }).anime
  ).toBe(true);
});
it('finds the earliest future date despite a backlog, unsorted metadata or missing dates', () => {
  const dates = [
    null,
    '2025-04-22',
    'unknown',
    '2025-04-19',
    '2025-04-21',
    '2025-04-20',
  ];
  expect(
    nearestPremiere(dates, (x) => Date.parse(x ?? ''), Date.parse('2025-04-20'))
  ).toBe('2025-04-21');
  expect(
    nearestPremiere(dates, (x) => Date.parse(x ?? ''), Date.parse('2025-04-22'))
  ).toBeUndefined();
});
