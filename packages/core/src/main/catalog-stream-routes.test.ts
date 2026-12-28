import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  catalogProviderRoutes,
  readCatalogProviderVariants,
} from './catalog-stream-routes.js';
type Context = Parameters<typeof catalogProviderRoutes>[0];
const addons = ['wild', 'nika', 'broad', 'tmdb'].map((instanceId) => ({
  instanceId,
}));
const ids = (prefixes?: string[]) => [
  { name: 'stream', types: ['series'], idPrefixes: prefixes },
];
const ctx = {
  addons,
  supportedResources: {
    wild: ids(),
    nika: ids(['nikaanimev2:']),
    broad: ids(['nika']),
    tmdb: ids(['tmdb']),
  },
} as unknown as Context;
const target = (videoId: string) => ({ type: 'series', videoId });
const pub = target('tt39181351:1:7');
const secret = target('nikaanimev2:private-fixture-7');
test('an opaque alias reaches its exact owner and no general addon; public primary keeps its order', () => {
  const initial = [ctx.addons[0], ctx.addons[2]];
  const { addons, routes } = catalogProviderRoutes(ctx, pub, initial, {
    targets: [secret, secret, pub],
  });
  assert.deepEqual(
    addons.map((a) => a.instanceId),
    ['wild', 'nika', 'broad']
  );
  assert.deepEqual(
    [...routes],
    [['nika', { primary: false, targets: [secret] }]]
  );
});
test('a composite with an opaque primary excludes generic or ambiguous handlers even with no aliases', () => {
  assert.deepEqual(
    catalogProviderRoutes(ctx, secret, ctx.addons, { targets: [] }).addons.map(
      (a) => a.instanceId
    ),
    ['nika']
  );
  const copy = {
    ...ctx,
    supportedResources: {
      ...ctx.supportedResources,
      broad: ctx.supportedResources.nika,
    },
  };
  assert.deepEqual(
    catalogProviderRoutes(copy, secret, copy.addons, { targets: [] }).addons,
    []
  );
  assert.deepEqual(
    catalogProviderRoutes(ctx, target('unclaimed:private'), ctx.addons, {
      targets: [],
    }).addons,
    []
  );
});
test('an inline primary does not trigger a new open or leak to a general addon', () => {
  const r = catalogProviderRoutes(ctx, pub, ctx.addons, {
    skipPrimary: true,
    targets: [secret],
  });
  assert.deepEqual(
    r.addons.map((a) => a.instanceId),
    ['nika']
  );
  assert.equal(r.routes.get('nika')?.primary, false);
});
test('one failing edition cannot remove good siblings or change provider priority', async () => {
  const rows = await readCatalogProviderVariants(
    pub,
    { primary: true, targets: [secret, target('nikaanimev2:other')] },
    async (t) => {
      if (t === secret) throw new Error('edition unavailable');
      if (t === pub) await new Promise((r) => setTimeout(r, 8));
      return { streams: [t.videoId] };
    }
  );
  assert.deepEqual(rows, {
    streams: [pub.videoId, 'nikaanimev2:other'],
    incomplete: true,
  });
  await assert.rejects(
    readCatalogProviderVariants(
      pub,
      { primary: false, targets: [secret] },
      async () => {
        throw new Error('unavailable');
      }
    ),
    /unavailable/
  );
});
