/* eslint-disable lingui/no-unlocalized-strings -- synthetic route fixtures */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  defaultParseSearch,
  defaultStringifySearch,
} from '@tanstack/react-router';
import { parseRouteSearch, validateDiscoverSearch } from './route-search.js';

test('preserves opaque decimal-only IDs in plain and serialized playback links', () => {
  const id = '21212121212121212121212121212121';
  for (const key of ['source', 'pick', 'playlist']) {
    assert.equal(parseRouteSearch('?' + key + '=' + id)[key], id);
    assert.equal(
      parseRouteSearch('?' + key + '=00000000000000000000000000000001')[key],
      '00000000000000000000000000000001'
    );
    assert.equal(
      parseRouteSearch(defaultStringifySearch({ [key]: id }))[key],
      id
    );
  }
});
test('preserves default parsing for ordinary, quoted and repeated search parameters', () => {
  for (const query of [
    '?start=1234&source=ab01&playlist=example',
    '?source=123&source=456',
    '?source=%2221212121212121212121212121212121%22',
    '?q=1234&trailer=0&genre=Drama',
    '?source=42&start=0',
    '?source=',
  ]) {
    assert.deepEqual(parseRouteSearch(query), defaultParseSearch(query));
  }
});

test('validates only supported ceilings on the personalized Discover section', () => {
  const section = 'for-you';
  for (const m of [30, 60, 90, 120]) {
    assert.deepEqual(validateDiscoverSearch({ section, minutes: m }), {
      section,
      minutes: m,
    });
    assert.deepEqual(validateDiscoverSearch({ section, minutes: String(m) }), {
      section,
      minutes: m,
    });
  }
  for (const minutes of [0, '0', 45, '120.5', '30min', ['30'], null, true]) {
    assert.equal(
      validateDiscoverSearch({ section, minutes }).minutes,
      undefined
    );
  }
  assert.equal(validateDiscoverSearch({ minutes: 30 }).minutes, undefined);
  assert.deepEqual(
    validateDiscoverSearch({ section: 'following', minutes: 30 }),
    {
      section: 'following',
      minutes: undefined,
    }
  );
  assert.equal(
    validateDiscoverSearch({ section: ['following'] }).section,
    undefined
  );
});

test('matches a reopened Discover link with a supported, invalid or cleared ceiling', async () => {
  // Node uses the SSR router export: router.navigate is intentionally a no-op.
  // Load each URL as a fresh deep link; browser tests cover in-app transitions.
  for (const [href, expected] of [
    ['/discover?section=for-you&minutes=30', 30],
    ['/discover?section=for-you&minutes=%2230%22', 30],
    ['/discover?section=for-you&minutes=30.0', 30],
    ['/discover?section=for-you&minutes=30&minutes=60', undefined],
    ['/discover?section=for-you&minutes=30&minutes=30', undefined],
    ['/discover?section=for-you&minutes=%5B30%5D', undefined],
    ['/discover?section=for-you&minutes=17', undefined],
    ['/discover?section=for-you', undefined],
  ] as const) {
    const root = createRootRoute();
    const discover = createRoute({
      getParentRoute: () => root,
      path: '/discover',
      validateSearch: validateDiscoverSearch,
    });
    const history = createMemoryHistory({ initialEntries: [href] });
    const router = createRouter({
      routeTree: root.addChildren([discover]),
      history,
      parseSearch: parseRouteSearch,
    });
    await router.load();
    // PageStack resolves the active view using the router's parsed location.
    const match = router.matchRoutes(router.latestLocation).at(-1);
    assert.equal(match?.search.minutes, expected);
    assert.equal(match?.search.section, 'for-you');
    history.destroy();
  }
});
