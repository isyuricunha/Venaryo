/* eslint-disable lingui/no-unlocalized-strings -- test names */
import test from 'node:test';
import assert from 'node:assert/strict';
import { airDay, dateOnly, premiereTime } from './air-date';
test('release labels and countdowns share the same local calendar day', () => {
  for (const raw of ['2027-01-09', '2027-01-09T00:00:00.0000000Z']) {
    assert.equal(dateOnly(raw), true);
    assert.equal(airDay(raw).getTime(), new Date(2027, 0, 9).getTime());
    assert.equal(premiereTime(raw), new Date(2027, 0, 9).getTime());
  }
  assert.equal(airDay('2027-01-01T00:00:00.0000000Z').getFullYear(), 2027);
});
test('live timestamps and precise premieres retain the provider instant', () => {
  for (const raw of ['2027-01-09T00:00:00.000Z', '2027-01-09T23:00:00+09:00']) {
    assert.equal(dateOnly(raw), false);
    assert.equal(premiereTime(raw), Date.parse(raw));
    assert.equal(airDay(raw).getDate(), new Date(raw).getDate());
  }
});
