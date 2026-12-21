/* eslint-disable lingui/no-unlocalized-strings -- synthetic conversion fixtures */
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import type { EngineEvent, EngineFactory, EngineFile } from './engine.js';
import type { Transcode } from './transcoding.js';

// Node does not build Lingui macros or have a shell. Substitute only those
// unrelated imports, so the real conversion wrapper handles every user action.
const shell = new Map([
  ['@lingui/core/macro', 'export const t = () => "fixture";'],
  ['@/lib/hosts/shell/bridge', 'export const appLog = () => {};'],
  ['./controller', 'export const trackLabel = () => "audio";'],
  ['./device-profile', 'export const deviceProfile = () => ({});'],
  ['./track-picks', 'export const chooseTracks = (_t, _s, picked) => picked;'],
]);
const hooks = registerHooks({
  resolve(name, context, next) {
    const replacement = context.parentURL?.endsWith('/transcoding.ts')
      ? shell.get(name)
      : undefined;
    return replacement === undefined
      ? next(name, context)
      : {
          url: 'data:text/javascript,' + encodeURIComponent(replacement),
          shortCircuit: true,
        };
  },
});
const { transcodingEngine } = await import('./transcoding.js');
hooks.deregister();

const file: EngineFile = {
  url: 'https://example.test/video',
  source: {
    Id: 'original',
    MediaStreams: [
      { Type: 'Audio', Index: 1 },
      { Type: 'Audio', Index: 2 },
    ],
  },
  item: { Id: 'item' },
  startMs: 4_000,
  paused: false,
  recovery: { rate: 1.25 },
  subtitles: [],
  prefs: {},
  subtitleDelayMs: 0,
  volume: null,
};

function setup() {
  const loads: EngineFile[] = [];
  const released: (string | null)[] = [];
  const starts: ReturnType<typeof Promise.withResolvers<Transcode>>[] = [];
  const events: EngineEvent[] = [];
  let send: (event: EngineEvent) => void = () => assert.fail('no decoder');
  const inner: EngineFactory = (emit) => {
    send = emit;
    return {
      load: (f) => loads.push(f),
      close() {},
      setPaused() {},
      setRate() {},
      seek() {},
      setVolume() {},
      setAudio() {},
      setSubtitle() {},
      setSubtitles() {},
    };
  };
  const player = transcodingEngine(inner, {
    open() {
      const request = Promise.withResolvers<Transcode>();
      starts.push(request);
      return request.promise;
    },
    close: (lease) => released.push(lease.playSessionId),
  })((event) => events.push(event), {});
  const deliver = async (index: number) => {
    starts[index].resolve({
      url: 'https://example.test/converted',
      source: file.source,
      playSessionId: String(index),
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
  };
  return { player, loads, released, deliver, events, send };
}

test('an explicit zero seek, pause and rate apply to the first actual decoded conversion', async () => {
  const { player, loads, deliver } = setup();
  player.load(file);
  player.seek(8_000);
  player.seek(0);
  player.setPaused(true);
  player.setRate!(1.5);
  await deliver(0);
  assert.equal(loads.length, 1);
  assert.equal(loads[0].startMs, 0);
  assert.equal(loads[0].paused, true);
  assert.equal(loads[0].recovery?.rate, 1.5);
});

test('late decoder events and superseded audio conversions cannot overwrite newer user intent', async () => {
  const { player, loads, released, deliver, send, events } = setup();
  player.load(file);
  await deliver(0);
  player.setAudio('server:2');
  player.seek(9_300);
  player.setPaused(true);
  player.setRate!(1.5);
  send({ type: 'position', positionMs: 4_000 });
  send({ type: 'state', state: { paused: false, rate: 1 } });
  assert.deepEqual(events.slice(-2), [
    { type: 'position', positionMs: 9_300 },
    { type: 'state', state: { paused: true, rate: 1.5 } },
  ]);
  player.setAudio('server:1');
  await deliver(2);
  await deliver(1);
  assert.equal(loads.length, 2);
  assert.equal(loads[1].startMs, 9_300);
  assert.equal(loads[1].paused, true);
  assert.equal(loads[1].recovery?.rate, 1.5);
  assert.deepEqual(released, ['0', '1']);
});

test('a new file discards earlier conversion intent and closes its stale grant', async () => {
  const { player, loads, released, deliver } = setup();
  player.load(file);
  player.seek(8_000);
  player.setPaused(true);
  player.setRate!(1.5);
  player.load({
    ...file,
    startMs: 2_000,
    paused: false,
    recovery: { rate: 1 },
  });
  await deliver(0);
  await deliver(1);
  assert.deepEqual(released, ['0']);
  assert.equal(loads.length, 1);
  assert.equal(loads[0].startMs, 2_000);
  assert.equal(loads[0].paused, false);
  assert.equal(loads[0].recovery?.rate, 1);
});
