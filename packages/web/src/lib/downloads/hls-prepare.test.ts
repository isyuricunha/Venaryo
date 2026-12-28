/* eslint-disable lingui/no-unlocalized-strings -- synthetic fixture */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  hlsArtifactFilePath,
  HlsArtifactExpired,
  nativeHlsExpiry,
  refreshExpiredHls,
  refreshedHlsSource,
  refreshedHlsAttempt,
  hlsDownload,
  hlsSourceError,
  parseHlsReply,
  preparationOf,
  waitForHlsArtifact,
} from './hls-prepare.js';
import {
  downloadAttempt,
  failedRetirementPatch,
  retiredDownloadJobs,
  nextDownloadSource,
  localDownloadFailure,
  sourceDownloadFailed,
  restartDownloadAttempt,
} from './failover.js';
import type { Download } from './types';

const id = 'a'.repeat(48);
const other = 'b'.repeat(48);
const source = {
  Id: 'named-source',
  Container: 'hls',
  VenaryoDownloadFormat: 'hls-mkv' as const,
  VenaryoDownloadKey: 'c'.repeat(64),
  VenaryoDownloadScope: 'opaque-scope',
};
const preparing = {
  Id: id,
  State: 'preparing',
  Format: 'mkv',
  Progress: { segmentsDone: 2, segmentsTotal: 8 },
  RetryAfterMs: 1000,
};
const ready = { Id: id, State: 'ready', Format: 'mkv' };
const delay = async () => undefined;

test('only a finite HLS source with an exact opted-in listing key gets preparation', () => {
  assert.equal(hlsDownload(source), true);
  assert.equal(
    hlsDownload({ ...source, VenaryoDownloadFormat: undefined }),
    false
  );
  assert.equal(hlsDownload({ ...source, IsInfiniteStream: true }), false);
  assert.equal(
    hlsDownload({ ...source, VenaryoDownloadKey: 'invalid' }),
    false
  );
  assert.deepEqual(preparationOf(source, 123), {
    startedAt: 123,
    selection: {
      MediaSourceId: 'named-source',
      VenaryoDownloadKey: 'c'.repeat(64),
      VenaryoDownloadScope: 'opaque-scope',
    },
  });
});

test('strict response contract; no arbitrary locator, error, status or progress', () => {
  assert.equal(parseHlsReply({ ...ready, Id: '../outside' }), undefined);
  assert.equal(parseHlsReply({ ...ready, Format: 'm3u8' }), undefined);
  assert.equal(
    parseHlsReply({ ...ready, State: { toString: 'bad' } }),
    undefined
  );
  assert.equal(
    parseHlsReply({ ...ready, State: 'failed', Error: 'private-url' }),
    undefined
  );
  assert.equal(
    parseHlsReply({ ...ready, State: 'failed', Error: 'resource-limit' })
      ?.Error,
    'resource-limit'
  );
  assert.deepEqual(
    parseHlsReply({
      ...preparing,
      Url: 'https://not-used.invalid/private',
      RetryAfterMs: 99999,
    })?.RetryAfterMs,
    5000
  );
  assert.equal(
    parseHlsReply({
      ...preparing,
      Progress: { segmentsDone: -1, bytes: 'private' },
    })?.Progress?.segmentsDone,
    undefined
  );
  assert.equal(hlsArtifactFilePath(id), `/Venaryo/Downloads/${id}/File`);
  assert.throws(() => hlsArtifactFilePath('../outside'));
});

test('polling returns only the ready artifact; tracks progress for the same opaque ID', async () => {
  const progress: string[] = [];
  const calls: string[] = [];
  const expected = await waitForHlsArtifact(
    {
      async start() {
        calls.push('start');
        return preparing;
      },
      async status(value) {
        calls.push(value);
        return ready;
      },
    },
    undefined,
    new AbortController().signal,
    () => true,
    async (reply) => {
      progress.push(reply.State);
    },
    delay
  );
  assert.deepEqual(calls, ['start', id]);
  assert.deepEqual(progress, ['preparing', 'ready']);
  assert.equal(expected.Id, id);
  assert.equal(expected.State, 'ready');
});

test('a missing persisted artifact demands fresh authenticated discovery before another POST', async () => {
  const calls: string[] = [];
  await assert.rejects(
    waitForHlsArtifact(
      {
        async start() {
          calls.push('stale-post');
          return { ...ready, Id: other };
        },
        async status(value) {
          calls.push(value);
          return undefined;
        },
      },
      id,
      new AbortController().signal,
      () => true,
      async () => {},
      delay
    ),
    HlsArtifactExpired
  );
  assert.deepEqual(calls, [id]);
  const pending: Download = {
    id: 'logical',
    base: 'fixture',
    userId: 'viewer',
    item: { Id: 'ep' },
    state: 'preparing',
    source,
    preparation: { ...preparationOf(source)!, id },
    failover: { ...downloadAttempt(), tried: [source.VenaryoDownloadKey] },
    bytes: 0,
    addedAt: 1,
  };
  const patch = refreshExpiredHls(pending, 100);
  assert.equal(patch?.hlsRenewed, true);
  assert.equal(patch?.preparation?.refresh, true);
  assert.equal(patch?.preparation?.id, undefined);
  assert.equal(patch?.preparation?.startedAt, 100);
  assert.deepEqual(patch?.failover?.tried, [source.VenaryoDownloadKey]);
  assert.equal(refreshExpiredHls({ ...pending, ...patch }), undefined);
  const misleading = { ...source, VenaryoDownloadKey: 'd'.repeat(64) };
  const fresh = {
    ...source,
    VenaryoDownloadScope: 'fresh-scope',
    MediaStreams: [
      {
        Type: 'Subtitle' as const,
        Index: 3,
        DeliveryUrl: '/authorized-sidecar',
      },
    ],
  };
  assert.equal(
    refreshedHlsSource([misleading, fresh], source, 'ep', () => true),
    fresh
  );
  assert.equal(
    preparationOf(fresh)?.selection.VenaryoDownloadScope,
    'fresh-scope'
  );
  assert.equal(
    refreshedHlsSource(
      [misleading, { ...misleading, VenaryoDownloadKey: 'e'.repeat(64) }],
      source,
      'ep',
      () => true
    ),
    undefined
  );
  assert.equal(
    refreshedHlsSource(
      [misleading, { ...misleading, VenaryoDownloadFormat: undefined }],
      source,
      'ep',
      () => true
    ),
    undefined
  );
  assert.equal(
    refreshedHlsSource([misleading], source, 'ep', () => true),
    misleading
  );
  assert.equal(
    refreshedHlsSource([misleading], source, 'ep', () => true, {
      ...downloadAttempt(),
      tried: [misleading.VenaryoDownloadKey],
    }),
    undefined
  );
  assert.equal(
    refreshedHlsSource(
      [{ ...misleading, Id: 'unrelated' }],
      source,
      'ep',
      () => true
    ),
    undefined
  );
  const attempt = refreshedHlsAttempt(pending.failover!, misleading);
  assert.equal(attempt.tried.length, 1);
  assert.equal(
    nextDownloadSource(
      [
        source,
        misleading,
        { ...source, Id: 'new', VenaryoDownloadKey: 'f'.repeat(64) },
      ],
      attempt,
      null,
      () => true
    )?.Id,
    'new'
  );
});

test('native queued/paused artifact expiry renews once with fresh job and unchanged source budget', () => {
  const job = {
    id: 'old-job',
    title: 'video',
    versionId: source.Id,
    files: [],
    texts: [],
  };
  const queued: Download = {
    id: 'logical',
    base: 'fixture',
    userId: 'viewer',
    item: { Id: 'ep' },
    state: 'queued',
    source: { ...source, Container: 'mkv' },
    artifactId: id,
    job,
    failover: { ...downloadAttempt(), tried: [source.VenaryoDownloadKey] },
    bytes: 20,
    addedAt: 1,
  };
  const failure = {
    id: job.id,
    state: 'failed',
    error: 'The server answered 404',
  };
  assert.equal(
    nativeHlsExpiry({ ...queued, state: 'paused' }, failure, true),
    undefined
  );
  assert.equal(nativeHlsExpiry(queued, failure, false), undefined);
  assert.equal(
    nativeHlsExpiry(queued, { ...failure, id: 'previous-job' }, true),
    undefined
  );
  assert.equal(
    nativeHlsExpiry(
      queued,
      { ...failure, error: 'The server answered 401' },
      true
    ),
    undefined
  );
  assert.equal(
    nativeHlsExpiry(
      queued,
      { ...failure, error: 'The server answered 403' },
      true
    ),
    undefined
  );
  const patch = nativeHlsExpiry(queued, failure, true)!;
  assert.equal(patch.state, 'preparing');
  assert.equal(patch.job, undefined);
  assert.equal(patch.artifactId, undefined);
  assert.equal(patch.bytes, 0);
  assert.equal(patch.preparation?.refresh, true);
  assert.deepEqual(patch.failover?.retired, [job.id]);
  assert.equal(patch.failover?.tried.length, 1);
  assert.equal(
    nativeHlsExpiry({ ...queued, hlsRenewed: true }, failure, true),
    undefined
  );
});

test('first-party busy is non-source and explicit native retry preserves the existing job', () => {
  const error = 'Download service temporarily busy';
  assert.equal(sourceDownloadFailed(error), false);
  assert.deepEqual(localDownloadFailure(error), { kind: 'busy' });
  assert.equal(
    restartDownloadAttempt({
      id: 'logical',
      base: 'fixture',
      userId: 'viewer',
      item: { Id: 'ep' },
      state: 'failed',
      source,
      job: {
        id: 'native',
        title: 'video',
        versionId: source.Id,
        files: [],
        texts: [],
      },
      failover: { ...downloadAttempt(), tried: [source.VenaryoDownloadKey] },
      bytes: 0,
      addedAt: 1,
    }),
    undefined
  );
});

test('mismatched artifact response and cancellation cannot start native download', async () => {
  const signal = new AbortController();
  await assert.rejects(
    waitForHlsArtifact(
      {
        async start() {
          throw Error('unexpected start');
        },
        async status() {
          return { ...ready, Id: other };
        },
      },
      id,
      signal.signal,
      () => true,
      async () => {},
      delay
    )
  );
  let calls = 0;
  await assert.rejects(
    waitForHlsArtifact(
      {
        async start() {
          return preparing;
        },
        async status() {
          calls++;
          return ready;
        },
      },
      undefined,
      signal.signal,
      () => true,
      async () => {
        signal.abort();
      },
      delay
    )
  );
  assert.equal(calls, 0);
});

test('a typed preparation failure is returned, not treated as an offline file', async () => {
  const result = await waitForHlsArtifact(
    {
      async start() {
        return { ...ready, State: 'failed', Error: 'authorization' };
      },
      async status() {
        throw Error('unexpected poll');
      },
    },
    undefined,
    new AbortController().signal,
    () => true,
    async () => {},
    delay
  );
  assert.equal(result.State, 'failed');
  assert.equal(result.Error, 'authorization');
});

test('only a rejected source or timed-out preparation can move to another source', () => {
  for (const reason of [
    'authorization',
    'resource-limit',
    'rate-limit',
    'cancelled',
    'queue-save',
    'invalid',
  ] as const)
    assert.equal(hlsSourceError(reason), undefined);
  for (const reason of ['unsupported', 'unavailable', 'timeout'] as const)
    assert.match(hlsSourceError(reason) ?? '', /^hls-/);
});

test('failed native expiry persistence restores the full old job and artifact, without overriding explicit changes', () => {
  const job = {
    id: 'old-job',
    title: 'video',
    versionId: source.Id,
    files: [],
    texts: [],
  };
  const old: Download = {
    id: 'logical',
    base: 'fixture',
    userId: 'viewer',
    item: { Id: 'ep' },
    state: 'downloading',
    source: { ...source, Container: 'mkv' },
    artifactId: id,
    job,
    failover: { ...downloadAttempt(), tried: [source.VenaryoDownloadKey] },
    version: { id: source.Id, label: 'video' },
    bytes: 123,
    total: 456,
    local: { video: 'old.partial', subtitles: ['old.srt'] },
    subtitleStreams: [3],
    addedAt: 1,
  };
  const failure = {
    id: job.id,
    state: 'failed',
    error: 'The server answered 404',
  };
  const transition = nativeHlsExpiry(old, failure, true)!;
  const optimistic = { ...old, ...transition };
  assert.deepEqual(
    retiredDownloadJobs(optimistic, new Set([job.id]), new Set(), true),
    []
  );
  const rollback = failedRetirementPatch(
    old,
    transition,
    optimistic,
    'save failed',
    failure.error
  )!;
  const restored = { ...optimistic, ...rollback };
  assert.equal(restored.state, 'failed');
  assert.equal(restored.job, job);
  assert.equal(restored.artifactId, id);
  assert.equal(restored.preparation, undefined);
  assert.equal(restored.hlsRenewed, undefined);
  assert.equal(restored.local, old.local);
  assert.deepEqual(restored.subtitleStreams, [3]);
  assert.equal(restored.bytes, 123);
  assert.equal(restored.total, 456);
  assert.deepEqual(restored.failover, old.failover);
  assert.equal(restored.retirementError, failure.error);
  assert.deepEqual(
    retiredDownloadJobs(restored, new Set([job.id]), new Set(), false),
    []
  );
  assert.equal(
    nativeHlsExpiry(restored, failure, true)?.preparation?.refresh,
    true
  );
  assert.equal(
    failedRetirementPatch(
      old,
      transition,
      { ...optimistic, state: 'paused' },
      'save failed',
      failure.error
    )?.state,
    'paused'
  );
  assert.equal(
    failedRetirementPatch(
      old,
      transition,
      undefined,
      'save failed',
      failure.error
    ),
    undefined
  );
  assert.equal(
    failedRetirementPatch(
      old,
      transition,
      { ...optimistic, id: 'replacement' },
      'save failed',
      failure.error
    ),
    undefined
  );
  assert.equal(
    failedRetirementPatch(
      old,
      transition,
      { ...optimistic, failover: downloadAttempt() },
      'save failed',
      failure.error
    ),
    undefined
  );
});
