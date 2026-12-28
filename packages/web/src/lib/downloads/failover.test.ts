/* eslint-disable lingui/no-unlocalized-strings -- synthetic fixture */
import test from 'node:test';
import assert from 'node:assert/strict';
import type { SourceInfo } from '@/lib/jellyfin/types';
import type { Download } from './types';
import {
  DOWNLOAD_ATTEMPT_LIMIT,
  compatibleDownload,
  downloadAttempt,
  downloadPreference,
  nextDownloadSource,
  sourceDownloadFailed,
  sourceKey,
  promoteDownloadBatches,
} from './failover.js';

const source = (
  id: string,
  languages = ['Portuguese (Brazil)'],
  release = 'release-' + id,
  ticks = 1_200_000_000
): SourceInfo => ({
  Id: id,
  VenaryoOfferId: 'offer-' + id,
  RunTimeTicks: ticks,
  VenaryoSourceRuntimeVerified: true,
  aiostreams: {
    name: 'Synthetic',
    languages,
    editions: [],
    release,
    type: 'http',
    description: '',
    addon: 'fixture',
    visualTags: [],
    audioTags: [],
    audioChannels: [],
  },
});
test('server order, 12 distinct attempts, persists across page restart', () => {
  const sources = Array.from({ length: 15 }, (_, i) => source(String(i)));
  let a = downloadAttempt();
  const picks: string[] = [];
  for (let n = 0; n < 15; n++) {
    const next = nextDownloadSource(sources, a, null, () => true);
    if (!next) break;
    picks.push(next.Id!);
    a = JSON.parse(
      JSON.stringify({
        ...a,
        tried: [...a.tried, sourceKey(next)],
        preference: a.preference ?? downloadPreference(next),
      })
    );
  }
  assert.equal(picks.length, DOWNLOAD_ATTEMPT_LIMIT);
  assert.deepEqual(
    picks,
    Array.from({ length: 12 }, (_, i) => String(i))
  );
  assert.equal(
    nextDownloadSource([...sources].reverse(), a, null, () => true),
    undefined
  );
});
test('manual selection first; incompatible/duplicate sources never substituted', () => {
  const manual = source('manual'),
    good = source('good'),
    bad = source('english', ['English']),
    pt = source('pt', ['Portuguese']),
    duplicate = { ...manual, Id: 'renewed' };
  const prefs = downloadPreference(manual);
  const state = {
    ...downloadAttempt(),
    requested: sourceKey(manual),
    preference: prefs,
  };
  assert.equal(
    nextDownloadSource([good, manual, bad], state, null, () => true),
    manual
  );
  const used = { ...state, tried: [sourceKey(manual)] };
  assert.equal(
    nextDownloadSource([duplicate, bad, pt, good], used, null, () => true),
    good
  );
  assert.equal(
    nextDownloadSource([duplicate, bad, pt], used, null, () => true),
    undefined
  );
  assert.equal(
    compatibleDownload(
      prefs,
      source('long', undefined, undefined, 1_400_000_000)
    ),
    false
  );
  const cut = source('cut');
  cut.aiostreams!.editions = ['Director’s cut'];
  assert.equal(compatibleDownload(prefs, cut), false);
});
test('unknown languages require same opaque release; subtitle tags remain compatible', () => {
  const prefs = downloadPreference(source('x', [], 'same'));
  assert.equal(compatibleDownload(prefs, source('y', [], 'other')), false);
  assert.equal(compatibleDownload(prefs, source('z', [], 'same')), true);
  const withSub = source('sub');
  withSub.DefaultSubtitleStreamIndex = 2;
  withSub.MediaStreams = [
    { Type: 'Subtitle', Language: 'por', Index: 2 },
    { Type: 'Audio', Language: 'pt-BR' },
  ];
  const noSub = source('no');
  noSub.MediaStreams = [{ Type: 'Audio', Language: 'pt-BR' }];
  assert.equal(compatibleDownload(downloadPreference(withSub), noSub), false);
});
test('only eligible sources; never retry on storage/auth/rate-limit or an exhausted cycle', () => {
  const bad = source('bad'),
    good = source('good');
  assert.equal(
    nextDownloadSource([bad, good], downloadAttempt(), null, (s) => s === good),
    good
  );
  assert.equal(
    nextDownloadSource([bad, good], downloadAttempt(), null, () => false),
    undefined
  );
  assert.equal(
    nextDownloadSource(
      [good],
      { ...downloadAttempt(), exhausted: true },
      null,
      () => true
    ),
    undefined
  );
  for (const e of [
    'Source denied access (HTTP 403)',
    'The server answered 404',
    'The server answered 503',
    'Source range was invalid',
    'Source timed out',
    'Source returned an invalid media body',
  ])
    assert.equal(sourceDownloadFailed(e), true, e);
  for (const e of [
    'The server answered 401',
    'The server answered 403',
    'The server answered 429',
    'Could not write download file',
    'No space left on device',
    'permission denied',
    null,
  ])
    assert.equal(sourceDownloadFailed(e), false, String(e));
});

test('catalog/runtime claims cannot justify a different cut; verified evidence or same release is needed', () => {
  const manual = { ...source('a'), VenaryoSourceRuntimeVerified: undefined };
  const other = { ...source('b'), VenaryoSourceRuntimeVerified: undefined };
  assert.equal(compatibleDownload(downloadPreference(manual), other), false);
  assert.equal(
    compatibleDownload(
      downloadPreference(manual),
      source('mirror', undefined, manual.aiostreams!.release)
    ),
    true
  );
  assert.equal(
    compatibleDownload(
      downloadPreference(source('verified-a')),
      source('verified-b')
    ),
    true
  );
});
test('only requested default subtitles are required; disabled or extra tracks do not block', () => {
  const a = source('a'),
    b = source('b');
  a.MediaStreams = [
    { Type: 'Subtitle', Index: 3, Language: 'por' },
    { Type: 'Subtitle', Index: 4, Language: 'eng' },
  ];
  a.DefaultSubtitleStreamIndex = 3;
  b.MediaStreams = [{ Type: 'Subtitle', Index: 8, Language: 'por' }];
  assert.equal(compatibleDownload(downloadPreference(a, true), b), true);
  b.MediaStreams = [];
  assert.equal(compatibleDownload(downloadPreference(a, true), b), false);
  assert.equal(compatibleDownload(downloadPreference(a, false), b), true);
});
test('opaque download keys reject duplicates across changing ordered aliases', () => {
  const first = { ...source('a'), VenaryoDownloadKey: 'opaque-same' };
  const duplicate = { ...source('b'), VenaryoDownloadKey: 'opaque-same' };
  const mirror = { ...source('c'), VenaryoDownloadKey: 'opaque-different' };
  const attempt = {
    ...downloadAttempt(),
    tried: [sourceKey(first)],
    preference: downloadPreference(first),
  };
  assert.equal(
    nextDownloadSource([duplicate, mirror], attempt, null, () => true),
    mirror
  );
});
test('cancellation promotes an unresolved existing batch sibling, never resurrects a cancelled one', () => {
  const base = {
    base: 'fixture',
    userId: 'viewer',
    batch: 'batch',
    item: { Id: 'fixture' },
    state: 'finding',
    bytes: 0,
    addedAt: 1,
  } as const;
  const list = [
    { ...base, id: 'leader', leader: true, group: null },
    { ...base, id: 'cancel' },
    { ...base, id: 'pause', state: 'paused' },
    { ...base, id: 'waiting' },
    { ...base, id: 'assigned', group: 'chosen' },
  ] as Download[];
  assert.deepEqual(
    promoteDownloadBatches(list, new Set(['leader', 'cancel'])),
    [{ id: 'waiting', patch: { leader: true, group: null } }]
  );
  assert.deepEqual(promoteDownloadBatches(list, new Set(['cancel'])), []);
});
