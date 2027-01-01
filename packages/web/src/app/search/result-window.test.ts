/* eslint-disable lingui/no-unlocalized-strings -- test descriptions are not UI text */
import assert from 'node:assert/strict';
import test from 'node:test';
import { searchPageSize } from './result-window';

test('non-TV search has an eight-title floor and complete poster rows', () => {
  for (const [columns, count] of [
    [2, 8],
    [3, 9],
    [4, 8],
    [5, 10],
    [8, 16],
  ]) {
    assert.equal(
      searchPageSize({ columns, list: false, narrow: true, tv: false }),
      count
    );
  }
  for (const narrow of [true, false]) {
    assert.equal(
      searchPageSize({ columns: 2, list: true, narrow, tv: false }),
      8
    );
  }
});

test('TV keeps its two-row grid and existing list page sizes', () => {
  assert.equal(
    searchPageSize({ columns: 2, list: false, narrow: true, tv: true }),
    4
  );
  assert.equal(
    searchPageSize({ columns: 6, list: false, narrow: false, tv: true }),
    12
  );
  assert.equal(
    searchPageSize({ columns: 2, list: true, narrow: true, tv: true }),
    4
  );
  assert.equal(
    searchPageSize({ columns: 6, list: true, narrow: false, tv: true }),
    6
  );
});
