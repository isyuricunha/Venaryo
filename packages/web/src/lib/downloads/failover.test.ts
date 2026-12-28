/* eslint-disable lingui/no-unlocalized-strings -- synthetic fixture */
import test from 'node:test';
import assert from 'node:assert/strict';
import type { SourceInfo } from '@/lib/jellyfin/types';
import {
  DOWNLOAD_ATTEMPT_LIMIT,
  compatibleDownload,
  downloadAttempt,
  downloadPreference,
  nextDownloadSource,
  sourceDownloadFailed,
  sourceKey,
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
  withSub.MediaStreams = [
    { Type: 'Subtitle', Language: 'por' },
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
    'The server answered 403',
    'The server answered 404',
    'The server answered 503',
    'Source range was invalid',
    'Source timed out',
    'Source returned an invalid media body',
  ])
    assert.equal(sourceDownloadFailed(e), true, e);
  for (const e of [
    'The server answered 401',
    'The server answered 429',
    'Could not write download file',
    'No space left on device',
    'permission denied',
    null,
  ])
    assert.equal(sourceDownloadFailed(e), false, String(e));
});
