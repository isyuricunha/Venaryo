import test from 'node:test';
import assert from 'node:assert/strict';
import { cinemaSchedule, cinemaWindow } from './cinema-window.js';
import { releaseTime } from './release-date.js';

const entry = (type: number, day: string) => ({
  type,
  release_date: day + 'T00:00:00.000Z',
});
const lookup = (dates: ReturnType<typeof entry>[], now: number) => {
  const schedule = cinemaSchedule(dates);
  return schedule === undefined ? undefined : cinemaWindow(schedule, now);
};
const cinema = entry(3, '2026-12-01');
const now = releaseTime('2026-12-29');

test('only a recent worldwide theatrical opening qualifies, including limited releases', () => {
  for (const dates of [
    [],
    [entry(1, '2026-12-01')],
    [entry(3, '2027-01-01')],
    [cinema, entry(3, '2020-01-01')],
    [entry(4, '2026-11-23'), cinema],
  ]) {
    assert.equal(lookup(dates, now), null);
  }
  const limited = entry(2, '2026-12-01');
  const end = releaseTime('2027-05-30');
  assert.deepEqual(lookup([limited, entry(6, '2026-12-02')], now), {
    until: end,
    release: null,
  });
  assert.equal(lookup([limited], end), null);
});

test('malformed theater or home dates never fabricate a positive badge', () => {
  for (const release_date of [
    '2026-02-30',
    '2026-12-01garbage',
    '',
    '2026-12-01T51:00:00Z',
  ]) {
    for (const type of [2, 3, 4, 5]) {
      assert.equal(lookup([cinema, { type, release_date }], now), undefined);
    }
  }
  assert.ok(lookup([cinema, { type: 6, release_date: '' }], now));
});

test('earliest digital or physical date ends the notice at the configured midnight', () => {
  for (const type of [4, 5]) {
    const dates = [
      entry(9 - type, '2027-02-01'),
      cinema,
      entry(type, '2027-01-01'),
    ];
    const until = releaseTime('2027-01-01');
    assert.deepEqual(lookup(dates, until - 1), {
      until,
      release: {
        date: '2027-01-01',
        format: type === 4 ? 'digital' : 'physical',
      },
    });
    assert.equal(lookup(dates, until), null);
    assert.equal(lookup(dates, until + 86400000), null);
    assert.equal(lookup([cinema, entry(type, '2026-12-01')], now), null);
  }
});

test('civil days and the hard cap are stable across DST; digital wins same-day ties', () => {
  const opens = entry(3, '2026-01-01');
  const midnight = releaseTime('2026-01-01');
  const until = releaseTime('2026-06-30');
  assert.equal(lookup([opens], midnight - 1), null);
  assert.deepEqual(lookup([opens], midnight), { until, release: null });
  assert.equal(lookup([opens], until), null);
  for (const homes of [
    [4, 5],
    [5, 4],
  ]) {
    assert.equal(
      lookup([opens, ...homes.map((t) => entry(t, '2026-02-01'))], midnight)
        ?.release?.format,
      'digital'
    );
  }
});
