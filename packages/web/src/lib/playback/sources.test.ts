/* eslint-disable lingui/no-unlocalized-strings -- isolated storage fixture */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lastVersions } from './sources.js';

test('only the same remembered version for the same viewer is marked unavailable', () => {
  const priorStorage = Object.getOwnPropertyDescriptor(
    globalThis,
    'localStorage'
  );
  const storage = new Map([
    [
      'aiostreams-web-last-versions',
      JSON.stringify({
        film: 'stale',
        other: 'other',
        unscoped: {
          id: 'unknown',
          timeline: {
            durationMs: 40000,
            roles: ['fake'],
            audioRoles: ['fake'],
          },
        },
      }),
    ],
  ]);
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    },
  });
  try {
    const base = 'https://library.example.test';
    const viewer = 'one';
    assert.deepEqual(lastVersions.get('film', base, viewer), { id: 'stale' });
    lastVersions.markUnavailable('film', base, viewer, 'a-different-id');
    assert.deepEqual(lastVersions.get('film', base, viewer), { id: 'stale' });
    lastVersions.markUnavailable('film', base, viewer, 'stale');
    assert.deepEqual(lastVersions.get('film', base, viewer), {
      id: 'stale',
      unavailable: true,
    });
    assert.deepEqual(lastVersions.get('film', base, 'another-viewer'), {
      id: 'stale',
    });
    assert.deepEqual(
      lastVersions.get('film', base + '/another-server', viewer),
      { id: 'stale' }
    );
    assert.deepEqual(lastVersions.get('other', base, viewer), { id: 'other' });
    assert.deepEqual(lastVersions.get('unscoped', base, viewer), {
      id: 'unknown',
    });
    lastVersions.set('film', base, viewer, { id: 'healthy' });
    lastVersions.markUnavailable('film', base, viewer, 'stale');
    assert.deepEqual(lastVersions.get('film', base, viewer), { id: 'healthy' });
    lastVersions.markUnavailable('film', base, viewer, 'healthy');
    lastVersions.set('film', base, viewer, { id: 'healthy' });
    assert.deepEqual(lastVersions.get('film', base, viewer), { id: 'healthy' });
  } finally {
    if (priorStorage)
      Object.defineProperty(globalThis, 'localStorage', priorStorage);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  }
});
