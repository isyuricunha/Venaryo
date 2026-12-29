import test from 'node:test';
import assert from 'node:assert/strict';
import type { TMDBMetadata } from '../metadata/tmdb.js';
import { cinemaNotice } from '../index.js';

test('simultaneous lookups share TMDB dates and reuse them across requests', async () => {
  let requests = 0;
  const tmdb = {
    async getReleaseDates(id: number) {
      requests++;
      assert.equal(id, 98765432);
      return [
        {
          type: 3,
          release_date: new Date(Date.now() - 2 * 86400000).toISOString(),
        },
      ];
    },
  } as TMDBMetadata;
  const read = () => cinemaNotice(tmdb, '98765432');
  const [a, b] = await Promise.all([read(), read()]);
  assert.ok(a);
  assert.deepEqual(b, a);
  assert.deepEqual(await read(), a);
  assert.equal(requests, 1);
});

test('lookup failure hides the warning and does not poison the server cache', async () => {
  let calls = 0;
  const tmdb = {
    async getReleaseDates() {
      calls++;
      throw new Error('offline');
    },
  } as unknown as TMDBMetadata;
  assert.equal(await cinemaNotice(tmdb, '98765431'), null);
  assert.equal(await cinemaNotice(tmdb, '98765431'), null);
  assert.equal(calls, 2);
});
