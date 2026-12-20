/* eslint-disable lingui/no-unlocalized-strings -- synthetic setting layers */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { syncedFlag, type Layer } from './store.js';
const key = 'autoPlayFirst';
const setting = syncedFlag(key, true, [], false);
function fixture(own?: string, inherited?: string): Layer {
  const saved: Record<string, string> = own === undefined ? {} : { [key]: own };
  const defaults: Record<string, string> =
    inherited === undefined ? {} : { [key]: inherited };
  return {
    own: () => saved,
    inherited: () => defaults,
    everyone: false,
    set(key, raw) {
      if (raw === undefined) delete saved[key];
      else saved[key] = raw;
    },
  };
}
test('unconfigured playback defaults to auto without overriding explicit opt-out or its legacy marker', () => {
  assert.equal(setting.read(fixture()), true);
  assert.equal(setting.read(fixture('0')), false);
  assert.equal(setting.read(fixture(undefined, '0')), false);
  assert.equal(setting.read(fixture('~', '1')), false);
  assert.equal(setting.read(fixture('1', '0')), true);
  const layer = fixture(undefined, '0');
  setting.write(true, layer);
  assert.equal(layer.own()[key], '1');
  setting.write(false, layer);
  assert.equal(setting.read(layer), false);
});
