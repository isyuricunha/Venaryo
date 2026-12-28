/* eslint-disable lingui/no-unlocalized-strings -- synthetic fixture */
import test from 'node:test';
import assert from 'node:assert/strict';
import type { SourceInfo } from '@/lib/jellyfin/types';
import type { Download } from './types';
import { downloadSelection } from './selection.js';
import {
  DOWNLOAD_ATTEMPT_LIMIT,
  downloadFailureDetail,
  restartDownloadAttempt,
  retireFailedAttempt,
  sourceAlias,
  downloadAttempt,
  nextDownloadSource,
  sourceDownloadFailed,
  sourceDownloadFailure,
  localDownloadFailure,
  retiredDownloadJobs,
  legacyDownloadAttempt,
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
  const sources: SourceInfo[] = Array.from({ length: 15 }, (_, i) =>
    i % 2 ? { Id: String(i) } : source(String(i), ['English'])
  );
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
        triedAliases: [...(a.triedAliases ?? []), sourceAlias(next)],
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
test('manual and initial batch choices rank first without excluding alternatives', () => {
  const manual = source('manual');
  const english = source('english', ['English']);
  english.aiostreams!.bingeGroup = 'group';
  const sparse = { Id: 'sparse' };
  const duplicate = { ...manual, Id: 'renewed' };
  const a = { ...downloadAttempt(), requested: sourceKey(manual) };
  assert.equal(
    nextDownloadSource([english, manual], a, 'group', () => true),
    manual
  );
  assert.equal(
    nextDownloadSource(
      [sparse, english],
      downloadAttempt(),
      'group',
      () => true
    ),
    english
  );
  const used = { ...a, tried: [sourceKey(manual)] };
  assert.equal(
    nextDownloadSource([duplicate, sparse, english], used, 'group', () => true),
    sparse
  );
});

const base: Download = {
  id: 'download',
  base: 'fixture',
  userId: 'viewer',
  item: { Id: 'fixture-item' },
  state: 'failed',
  bytes: 0,
  addedAt: 1,
};
const job = {
  id: 'native-job',
  title: 'Synthetic',
  versionId: 'a',
  files: [],
  texts: [],
};

for (const [kind, id] of [
  ['Movie', 'movie-one'],
  ['Episode', 'series-episode-one'],
  ['Episode', 'anime-episode-one'],
] as const) {
  test(`${id}: old persisted incompatible metadata no longer excludes this item's alternatives`, () => {
    const chosen = source('a');
    chosen.DefaultSubtitleStreamIndex = 3;
    chosen.MediaStreams = [{ Type: 'Subtitle', Index: 3, Language: 'por' }];
    const alternative = source('other', ['Japanese']);
    alternative.aiostreams!.editions = ['Director’s cut'];
    alternative.RunTimeTicks = 99_000_000;
    alternative.VenaryoSourceRuntimeVerified = undefined;
    alternative.MediaStreams = [];
    const missing: SourceInfo = { Id: 'sparse' };
    const persisted = JSON.parse(
      JSON.stringify({
        ...base,
        item: { Id: id, Type: kind },
        job,
        failover: {
          ...downloadAttempt(),
          tried: [sourceKey(chosen)],
          preference: {
            languages: ['Portuguese (Brazil)'],
            subtitles: ['por'],
            editions: [],
            runtime: chosen.RunTimeTicks,
            release: 'release-a',
          },
        },
      })
    ) as Download;
    const retired = retireFailedAttempt(
      persisted,
      { id: job.id, state: 'failed', error: 'Source timed out' },
      true
    );
    assert.ok(retired?.failover);
    assert.equal(retired.failover.firstSourceError, 'Source timed out');
    assert.equal(retired.failover.lastSourceError, 'Source timed out');
    assert.equal(retired.job, undefined);
    // The runner asks for this exact item and considers its returned list only.
    const itemLists: Record<string, SourceInfo[]> = {
      [id]: [chosen, alternative, missing],
      'unrelated-item': [source('unrelated')],
    };
    assert.equal(
      nextDownloadSource(
        itemLists[persisted.item.Id!],
        retired.failover,
        null,
        () => true
      ),
      alternative
    );
    assert.equal(
      nextDownloadSource(
        itemLists[persisted.item.Id!],
        retired.failover,
        null,
        (s) => s !== alternative
      ),
      missing
    );
  });
}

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
    'Invalid download redirect',
    'Too many download redirects',
    'Download provider headers could not be scoped',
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

test('three-source exhaustion retains the actual last source error', () => {
  const sources = ['a', 'b', 'c'].map((id) => source(id));
  const d = {
    ...base,
    job,
    failover: { ...downloadAttempt(), tried: sources.map(sourceKey) },
  };
  const failed = { id: job.id, state: 'failed', error: 'Source timed out' };
  const retired = retireFailedAttempt(d, failed, true);
  assert.ok(retired?.failover);
  assert.equal(
    nextDownloadSource(sources, retired.failover, null, () => true),
    undefined
  );
  assert.equal(
    downloadFailureDetail('No more sources', retired.failover.lastSourceError),
    'No more sources · Source timed out'
  );
  assert.equal(
    downloadFailureDetail('Summary', 'private arbitrary error'),
    'Summary'
  );
  assert.equal(
    downloadFailureDetail('Summary', 'Source disconnected', 'Source timed out'),
    'Summary · Source timed out · Source disconnected'
  );
  assert.equal(
    downloadFailureDetail(
      'Summary',
      'Source disconnected',
      'Source disconnected'
    ),
    'Summary · Source disconnected'
  );
  assert.equal(
    retireFailedAttempt({ ...d, state: 'paused' }, failed, true),
    undefined
  );
  assert.equal(
    retireFailedAttempt(
      d,
      { ...failed, error: 'The server answered 429' },
      true
    ),
    undefined
  );
  assert.equal(retireFailedAttempt(d, failed, false), undefined);
});

test('explicit retry after 12 failures gets fresh budget and retires terminal native job', () => {
  const old = {
    ...base,
    job,
    failover: {
      ...downloadAttempt(),
      requested: 'first',
      requestedAlias: 'first-alias',
      tried: Array.from({ length: 12 }, (_, i) => String(i)),
      triedAliases: ['old-alias'],
      retired: ['prior-job'],
      exhausted: true,
      lookupErrors: 3,
      lastSourceError: 'The server answered 503',
    },
  };
  assert.equal(
    retireFailedAttempt(
      old,
      { id: job.id, state: 'failed', error: 'Source timed out' },
      true
    ),
    undefined
  );
  const next = restartDownloadAttempt(old);
  assert.deepEqual(next?.failover, {
    tried: [],
    retired: ['prior-job', 'native-job'],
    requested: 'first',
    requestedAlias: 'first-alias',
    refreshOnRetry: true,
  });
  assert.equal(next?.state, 'finding');
  assert.equal(next?.job, undefined);
  assert.equal(next?.bytes, 0);
  assert.equal(next?.error, undefined);
  assert.ok(
    next?.failover &&
      nextDownloadSource([{ Id: 'fresh' }], next.failover, null, () => true)
  );
  assert.equal(
    downloadFailureDetail('12 failed', 'The server answered 503'),
    '12 failed · The server answered 503'
  );
});

test('explicit retry after lookup resets exclusions but keeps cleanup IDs', () => {
  const d = {
    ...base,
    failover: {
      ...downloadAttempt(),
      tried: ['prior-source'],
      retired: ['prior-job'],
      lookupErrors: 3,
      exhausted: true,
    },
  };
  assert.deepEqual(restartDownloadAttempt(d)?.failover, {
    tried: [],
    retired: ['prior-job'],
    refreshOnRetry: true,
  });
  assert.equal(restartDownloadAttempt({ ...d, state: 'paused' }), undefined);
  assert.equal(
    restartDownloadAttempt({ ...d, job, failover: downloadAttempt() }),
    undefined
  );
});

test('opaque download keys reject duplicates across changing ordered aliases', () => {
  const first = { ...source('a'), VenaryoDownloadKey: 'opaque-same' };
  const duplicate = { ...source('b'), VenaryoDownloadKey: 'opaque-same' };
  const mirror = { ...source('c'), VenaryoDownloadKey: 'opaque-different' };
  const attempt = {
    ...downloadAttempt(),
    tried: [sourceKey(first)],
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

test('exact selected key outranks an earlier descriptor sharing its alias', () => {
  const wrong = { ...source('alias'), VenaryoDownloadKey: 'hmac-other' };
  const chosen = { ...source('alias'), VenaryoDownloadKey: 'hmac-picked' };
  const a = {
    ...downloadAttempt(),
    requested: sourceKey(chosen),
    requestedAlias: sourceAlias(chosen),
  };
  assert.equal(
    nextDownloadSource([wrong, chosen], a, null, () => true),
    chosen
  );
  assert.equal(
    nextDownloadSource([wrong], a, null, () => true),
    wrong
  );
});

test('known failures preserve status and use only bounded localized classifications', () => {
  assert.deepEqual(sourceDownloadFailure('The server answered 503'), {
    kind: 'http',
    status: 503,
  });
  assert.deepEqual(sourceDownloadFailure('Source denied access (HTTP 403)'), {
    kind: 'denied',
  });
  assert.deepEqual(
    sourceDownloadFailure('Download provider headers could not be scoped'),
    { kind: 'header-scope' }
  );
  const label = (r: NonNullable<ReturnType<typeof sourceDownloadFailure>>) =>
    r.kind === 'http' ? 'HTTP ' + r.status : r.kind;
  assert.equal(
    downloadFailureDetail(
      'Summary',
      'The server answered 503',
      'Source timed out',
      label
    ),
    'Summary · timeout · HTTP 503'
  );
  assert.equal(
    downloadFailureDetail(
      'Summary',
      'arbitrary private text',
      undefined,
      label
    ),
    'Summary'
  );
});

test('empty initial lookup can explicitly retry fresh discovery', () => {
  const next = restartDownloadAttempt({
    ...base,
    state: 'needs-version',
    failover: downloadAttempt(),
  });
  assert.equal(next?.state, 'finding');
  assert.equal(next?.failover?.refreshOnRetry, true);
  assert.deepEqual(next?.failover?.tried, []);
});

test('legacy queue with exact source or old slot avoids repeating the failed source', () => {
  const exact = { ...source('actual'), VenaryoDownloadKey: 'exact' };
  const failed = { id: job.id, state: 'failed', error: 'Source disconnected' };
  const patch = retireFailedAttempt(
    { ...base, job, source: exact },
    failed,
    true
  );
  assert.ok(patch?.failover);
  assert.deepEqual(patch.failover.tried, ['exact']);
  const duplicate = { ...exact, Id: 'reissued' };
  const alternative = { Id: 'alternative' };
  assert.equal(
    nextDownloadSource(
      [duplicate, alternative],
      patch.failover,
      null,
      () => true
    ),
    alternative
  );
  const old = { ...base, job, source: source('legacy') };
  const legacy = legacyDownloadAttempt(old);
  assert.ok(legacy);
  assert.deepEqual(legacy.legacyTriedAliases, ['legacy']);
  assert.equal(
    nextDownloadSource(
      [{ ...source('legacy'), VenaryoDownloadKey: 'new-key' }, alternative],
      legacy,
      null,
      () => true
    ),
    alternative
  );
  assert.equal(
    retireFailedAttempt(
      { ...base, job, source: { Id: base.item.Id } },
      failed,
      true
    ),
    undefined
  );
  assert.equal(
    retireFailedAttempt(
      {
        ...base,
        job,
        failover: { ...downloadAttempt(), terminalSourceError: failed.error },
      },
      failed,
      true
    ),
    undefined
  );
});

test('explicit retry renews known source and admission failures, not auth/storage errors', () => {
  const old = { ...base, job, error: 'Source disconnected' };
  assert.equal(restartDownloadAttempt(old)?.job, undefined);
  assert.deepEqual(restartDownloadAttempt(old)?.failover?.retired, [job.id]);
  const blocked = {
    ...base,
    job,
    error: 'Fonte desconectada',
    failover: {
      ...downloadAttempt(),
      tried: ['one'],
      terminalSourceError: 'Source disconnected',
    },
  };
  assert.equal(restartDownloadAttempt(blocked)?.failover?.refreshOnRetry, true);
  assert.equal(
    restartDownloadAttempt({ ...base, job, error: 'Download request rejected' })
      ?.job,
    undefined
  );
  assert.equal(
    restartDownloadAttempt({ ...base, job, error: 'The server answered 401' }),
    undefined
  );
  assert.equal(
    restartDownloadAttempt({
      ...base,
      job,
      error: 'No space left on device',
      failover: {
        ...downloadAttempt(),
        tried: ['one'],
        lastSourceError: 'Source timed out',
      },
    }),
    undefined
  );
});

test('retired workers are never removed during an optimistic, undurable queue update', () => {
  const old = {
    ...base,
    job,
    failover: { ...downloadAttempt(), retired: ['earlier-job'] },
  };
  const optimistic = {
    ...old,
    failover: { ...old.failover, retired: ['earlier-job', job.id] },
  };
  const reported = new Set(['earlier-job', job.id]);
  assert.deepEqual(
    retiredDownloadJobs(optimistic, reported, new Set(), true),
    []
  );
  // Failed persistence restored the old entry: the native job remains intact.
  assert.deepEqual(retiredDownloadJobs(old, reported, new Set(), false), [
    'earlier-job',
  ]);
  // Successfully persisted: the old transfer is now eligible for cleanup.
  assert.deepEqual(
    retiredDownloadJobs(optimistic, reported, new Set(['earlier-job']), false),
    [job.id]
  );
});

test('native non-source error labels discard unbounded text without changing fallback policy', () => {
  const unknown =
    'private URL https://example.invalid/token or path /device/private';
  assert.deepEqual(localDownloadFailure(unknown), { kind: 'unknown' });
  assert.deepEqual(localDownloadFailure('Could not save /device/private'), {
    kind: 'storage',
  });
  assert.deepEqual(localDownloadFailure('The server answered 401'), {
    kind: 'http',
    status: 401,
  });
  assert.deepEqual(localDownloadFailure('Download request rejected'), {
    kind: 'admission',
  });
  assert.equal(sourceDownloadFailed(unknown), false);
  assert.equal(sourceDownloadFailed('Download request rejected'), false);
  const rejected = {
    ...base,
    job,
    error: 'Localized rejection',
    failover: {
      ...downloadAttempt(),
      terminalAdmissionRejected: true as const,
    },
  };
  assert.equal(
    restartDownloadAttempt(rejected)?.failover?.refreshOnRetry,
    true
  );
});

test('the exact scoped download key accompanies native requests; legacy scope stays absent', () => {
  const s = {
    Id: 'actual',
    VenaryoDownloadKey: 'opaque-key',
    VenaryoDownloadScope: 'opaque-scope',
  };
  assert.deepEqual(downloadSelection(s), {
    MediaSourceId: 'actual',
    VenaryoDownloadKey: 'opaque-key',
    VenaryoDownloadScope: 'opaque-scope',
  });
  assert.deepEqual(
    downloadSelection({ ...s, VenaryoDownloadScope: undefined }),
    { MediaSourceId: 'actual', VenaryoDownloadKey: 'opaque-key' }
  );
  assert.deepEqual(downloadSelection({ ...s, VenaryoDownloadKey: undefined }), {
    MediaSourceId: 'actual',
  });
});
