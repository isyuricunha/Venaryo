/* eslint-disable lingui/no-unlocalized-strings -- synthetic hls.js error codes */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  hlsResponseStatus,
  mayFallbackToNativeHls,
  automaticHlsFragmentPolicy,
} from './hls-startup-fallback.js';

test('known HTTP failures never retry the same HLS URL through another renderer', () => {
  for (const status of [400, 401, 403, 404, 410, 429, 500, 503, 599])
    for (const detail of [
      'manifestLoadError',
      'fragLoadError',
      'bufferAppendError',
    ])
      assert.equal(
        mayFallbackToNativeHls('networkError', detail, status),
        false
      );
  assert.equal(hlsResponseStatus(0, 403), 403);
  assert.equal(hlsResponseStatus(200, 503), 503);
  assert.equal(hlsResponseStatus(404, 0), 404);
  assert.equal(hlsResponseStatus(200, undefined), 200);
  assert.equal(hlsResponseStatus(NaN, '403'), undefined);
});

test('the library keeps the usual retry choices outside an unattended refusal', () => {
  let unattended = true;
  const errorRetry = {
    maxNumRetry: 6,
    retryDelayMs: 1000,
    maxRetryDelayMs: 8000,
  };
  const timeoutRetry = { maxNumRetry: 4, retryDelayMs: 0, maxRetryDelayMs: 0 };
  const active = automaticHlsFragmentPolicy(
    {
      default: {
        maxTimeToFirstByteMs: 10000,
        maxLoadTimeMs: 120000,
        errorRetry,
        timeoutRetry,
      },
    },
    () => unattended
  );
  const shouldRetry = active.default.errorRetry!.shouldRetry!;
  const request = (code: number) => ({
    code,
    url: 'https://fixture.example/segment',
  });
  assert.equal(shouldRetry(errorRetry, 0, false, request(403), true), false);
  assert.equal(shouldRetry(errorRetry, 0, false, request(503), true), true);
  assert.equal(shouldRetry(errorRetry, 0, false, request(0), false), false);
  assert.equal(shouldRetry(errorRetry, 0, true, request(0), true), true);
  assert.equal(active.default.timeoutRetry, timeoutRetry);
  unattended = false;
  assert.equal(shouldRetry(errorRetry, 0, false, request(403), true), true);
  assert.equal(shouldRetry(errorRetry, 6, false, request(503), false), false);
});

test('only opaque media loads or credible renderer differences allow native fallback', () => {
  assert.equal(mayFallbackToNativeHls('networkError', 'fragLoadError'), true);
  assert.equal(
    mayFallbackToNativeHls('networkError', 'manifestParsingError', 200),
    true
  );
  assert.equal(
    mayFallbackToNativeHls('mediaError', 'bufferIncompatibleCodecsError'),
    true
  );
  assert.equal(
    mayFallbackToNativeHls('networkError', 'manifestLoadError', 200),
    false
  );
  for (const detail of [
    'manifestLoadTimeOut',
    'fragLoadTimeOut',
    'keyLoadError',
    'keyLoadTimeOut',
    'fragDecryptError',
    'levelEmptyError',
    'unknown',
  ])
    assert.equal(mayFallbackToNativeHls('networkError', detail), false);
  assert.equal(
    mayFallbackToNativeHls('keySystemError', 'bufferAppendError'),
    false
  );
});
