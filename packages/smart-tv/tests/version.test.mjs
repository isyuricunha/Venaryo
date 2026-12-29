import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { resolveTvVersion } from '../scripts/version.mjs';

const appPackage = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8')
);
const servicePackage = JSON.parse(
  readFileSync(
    new URL('../webos-service/package.json', import.meta.url),
    'utf8'
  )
);

test('local app and Luna service versions share the stable submission floor', () => {
  assert.equal(resolveTvVersion(appPackage.version), appPackage.version);
  assert.equal(servicePackage.version, appPackage.version);
  assert.ok(Number(appPackage.version.split('.')[0]) >= 1);
});

test('a grouped stable release may override the local default', () => {
  assert.equal(resolveTvVersion('1.0.0'), '1.0.0');
  assert.equal(resolveTvVersion('1.0.0', '2.7.19'), '2.7.19');
  assert.equal(resolveTvVersion('1.0.0', '255.255.65535'), '255.255.65535');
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
    assert.throws(() => resolveTvVersion('1.0.0', value), /TV package version/);
  }
  assert.throws(() => resolveTvVersion('not-a-version'));
});
