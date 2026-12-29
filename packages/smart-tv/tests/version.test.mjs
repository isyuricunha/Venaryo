import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveTvVersion } from '../scripts/version.mjs';

test('a grouped stable release may override the local default', () => {
  assert.equal(resolveTvVersion('0.1.0'), '0.1.0');
  assert.equal(resolveTvVersion('0.1.0', '2.7.19'), '2.7.19');
  assert.equal(resolveTvVersion('0.1.0', '255.255.65535'), '255.255.65535');
});

test('invalid or unsupported grouped versions are not packaged', () => {
  for (const value of [
    '',
    '01.1.0',
    '0.01.0',
    '0.1.00',
    '1.2',
    '1.2.3-beta',
    '1.2.3+extra',
    '1.2.3\n',
    ' 1.2.3',
    '256.1.0',
    '1.256.0',
    '1.2.65536',
    '1.2.-3',
  ]) {
    assert.throws(() => resolveTvVersion('0.1.0', value), /TV package version/);
  }
  assert.throws(() => resolveTvVersion('not-a-version'));
});
