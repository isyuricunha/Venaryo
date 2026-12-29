import test from 'node:test';
import assert from 'node:assert/strict';
import { cinemaWindow } from './cinema-window.js';
import { releaseTime } from './release-date.js';

const entry = (type: number, day: string) => ({
  type,
  release_date: day + 'T00:00:00.000Z',
});
const cinema = entry(3, '2026-12-01');
const now = releaseTime('2026-12-29');

test('only a recent theatrical opening qualifies, including limited releases', () => {
  for (const dates of [
    [],
    [entry(1, '2026-12-01')],
    [entry(3, '2027-01-01')],
    [entry(2, '2026-02-30')],
    [cinema, entry(3, '2020-01-01')],
  ]) {
    assert.equal(cinemaWindow(dates, now), null);
  }
  const limited = entry(2, '2026-12-01');
  const end = releaseTime('2026-12-01') + 180 * 86400000;
  assert.deepEqual(cinemaWindow([limited, entry(6, '2026-12-02')], now), {
    until: end,
    release: null,
  });
  assert.equal(cinemaWindow([limited], end), null);
});

test('earliest digital or physical date ends the notice at local midnight', () => {
  for (const type of [4, 5]) {
    const dates = [
      entry(9 - type, '2027-02-01'),
      cinema,
      entry(type, '2027-01-01'),
    ];
    const until = releaseTime('2027-01-01');
    assert.deepEqual(cinemaWindow(dates, until - 1), {
      until,
      release: {
        date: '2027-01-01',
        format: type === 4 ? 'digital' : 'physical',
      },
    });
    assert.equal(cinemaWindow(dates, until), null);
    assert.equal(cinemaWindow(dates, until + 86400000), null);
    assert.equal(cinemaWindow([cinema, entry(type, '2026-12-01')], now), null);
  }
});
