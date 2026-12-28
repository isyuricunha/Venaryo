/* eslint-disable lingui/no-unlocalized-strings -- synthetic fixture */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  hlsArtifactFilePath,
  hlsDownload,
  hlsSourceError,
  parseHlsReply,
  preparationOf,
  waitForHlsArtifact,
} from './hls-prepare.js';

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

test('reopening a persisted job polls it and re-prepares once if its lease expired', async () => {
  const calls: string[] = [];
  const data = await waitForHlsArtifact(
    {
      async start() {
        calls.push('start');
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
  );
  assert.deepEqual(calls, [id, 'start']);
  assert.equal(data.Id, other);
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
