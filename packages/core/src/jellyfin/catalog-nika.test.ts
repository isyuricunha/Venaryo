import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deflateRawSync } from 'node:zlib';
import { nikaCatalogFields } from './catalog-nika.js';

const pack = (extra: object, prefix = 'nikaanime2') =>
  prefix +
  ':' +
  deflateRawSync(
    JSON.stringify({ v: 1, m: 0, a: 0, y: 0, s: 1, e: 7, ...extra })
  ).toString('base64url');
const candidate = (id = 'fixture-7', type = 'anime', numbering = 'anime') => ({
  id,
  type,
  numbering,
});
const at = (provider: string, entries: unknown[]) => ({
  [provider]: {
    candidates: entries,
    source: 'https://invalid.example/private',
  },
});

test('corroborates a sparse release with the same scoped candidate without exposing its transport', () => {
  const release = nikaCatalogFields(
    pack({ r: at('homura', [candidate(), candidate()]) })
  );
  const episode = nikaCatalogFields(
    pack(
      { m: 63098, a: 204011, y: 2026, r: at('homura', [candidate()]) },
      'nikaanimev2'
    )
  );
  assert.ok(release && episode);
  assert.equal(release.mal, undefined);
  assert.deepEqual(release.candidateKeys, episode.candidateKeys);
  assert.equal(release.candidateKeys.length, 1);
  assert.match(release.candidateKeys[0], /^[\da-f]{64}$/);
  assert.equal(episode.mal, 63098);
  assert.equal(episode.anilist, 204011);
  assert.equal(episode.year, 2026);
  assert.ok(
    !JSON.stringify(release).includes('fixture') &&
      !JSON.stringify(release).includes('example')
  );
});

test('provider, candidate type, numbering and exact case are part of the identity', () => {
  const fixture = (p: string, c: unknown) =>
    nikaCatalogFields(pack({ r: at(p, [c]) }))!.candidateKeys[0];
  const a = fixture('homura', candidate());
  assert.notEqual(a, fixture('tomato', candidate()));
  assert.notEqual(a, fixture('homura', candidate('fixture-7', 'movie')));
  assert.notEqual(
    a,
    fixture('homura', candidate('fixture-7', 'anime', 'tmdb'))
  );
  assert.notEqual(a, fixture('homura', candidate('Fixture-7')));
});

test('refuses bad fields and boundedly ignores network-like candidates and unknown providers', () => {
  assert.equal(nikaCatalogFields('http://invalid'), undefined);
  assert.equal(nikaCatalogFields(pack({ s: -1 })), undefined);
  assert.equal(nikaCatalogFields(pack({ e: 1.5 })), undefined);
  assert.equal(nikaCatalogFields(pack({ m: '63098' })), undefined);
  assert.equal(nikaCatalogFields(pack({ y: 321 })), undefined);
  assert.equal(nikaCatalogFields(pack({ t: 'x'.repeat(40000) })), undefined);
  const r = {
    ...at('homura', [
      candidate('https://invalid'),
      { id: {} },
      { ...candidate(), type: '//' },
    ]),
    ...at('untrusted', [candidate()]),
  };
  assert.deepEqual(nikaCatalogFields(pack({ r }))?.candidateKeys, []);
  assert.deepEqual(
    nikaCatalogFields(
      pack({
        r: at(
          'homura',
          Array.from({ length: 33 }, () => candidate())
        ),
      })
    )?.candidateKeys,
    []
  );
});
