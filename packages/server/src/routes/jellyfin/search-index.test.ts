import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AIOStreams,
  Catalog,
  MetaPreview,
  UserData,
} from '@aiostreams/core';
import {
  approvedNoticeScope,
  globalWarmConfigScope,
  indexBudget,
  prepareGlobalWarmData,
  SearchIndex,
} from './search-index.js';
import { publicWarmPreview, publicWarmSource } from './global-warm-scope.js';

const binding = vi.hoisted(() => ({
  state: null as {
    revision: string;
    parentUuid: string | null;
    parentRevision: string | null;
  } | null,
  alias: null as { uuid: string; encryptedPassword: string } | null,
  denied: new Set<string>(),
  reads: 0,
  accessKey: null as string | null,
}));
vi.mock('../../viewer-policy.js', () => ({
  viewerDenial: (uuid: string) => (binding.denied.has(uuid) ? 'blocked' : null),
}));
const runtime = vi.hoisted(() => ({
  bootstrap: { baseUrl: 'https://fixture.invalid' },
  http: {
    requestUrlMappings: {} as Record<string, string>,
    hostnameUserAgentOverrides: {} as Record<string, string>,
    addonProxy: [] as string[],
  },
  presets: {
    cinemeta: { url: ['https://v3-cinemeta.strem.io'] },
    animeKitsu: { url: ['https://anime-kitsu.strem.fun'] },
  },
  resources: {
    warm: {
      enabled: true,
      scope: 'global',
      profile: 'aggressive',
      indexMiB: 1,
      aliases: [] as string[],
    },
  },
}));

vi.mock('@aiostreams/core', async () => {
  vi.stubEnv('BASE_URL', runtime.bootstrap.baseUrl);
  vi.stubEnv('SECRET_KEY', '4'.repeat(64));
  vi.stubEnv('REDIS_URI', '');
  const { createRequire } = await import('node:module');
  const actual = createRequire(import.meta.url)(
    '../../../../core/dist/index.js'
  ) as typeof import('@aiostreams/core');
  return {
    ...actual,
    config: runtime,
    getConfigAccessKey: () => binding.accessKey,
    resolveConfigAliasFresh: async () => {
      binding.reads++;
      return binding.alias;
    },
    UserRepository: {
      getConfigRevisionWithParent: async () => binding.state,
    },
  };
});

const cine = {
  type: 'cinemeta',
  instanceId: 'cinemeta-1',
  enabled: true,
  options: { resources: ['catalog', 'meta'], name: 'Display label' },
};
const kitsu = {
  type: 'anime-kitsu',
  instanceId: 'kitsu-1',
  enabled: true,
  options: {},
};
const privatePreset = {
  type: 'custom',
  instanceId: 'private-1',
  enabled: true,
  options: {
    url: 'https://private.invalid/example-credential/manifest.json',
  },
};
const shelf: Catalog = { id: 'cinemeta-1abcd.top', type: 'movie', name: 'Top' };
const title: MetaPreview = {
  id: 'tt0000001',
  type: 'movie',
  name: 'The Silver Harp',
  originalTitle: 'O Arpa de Prata',
  releaseInfo: '2026',
  poster: 'https://images.metahub.space/poster/medium/tt0000001/img',
};
const max = 1024 * 1024;
const deadline = () => Date.now() + 45_000;

function account(fields: Partial<UserData> = {}): UserData {
  return {
    uuid: '17b2984e-2b3d-4c7d-a12a-a8a28307a3f3',
    checkOwned: true,
    sortCriteria: { global: [] },
    formatter: { id: 'gdrive' },
    presets: [cine, privatePreset],
    ...fields,
  };
}

function engineOf(
  data: UserData,
  options: {
    catalog?: Catalog;
    hidden?: boolean;
    unproven?: boolean;
    manifestUrl?: string;
    headers?: Record<string, string>;
    provider?: 'cinemeta' | 'anime-kitsu' | 'custom';
    library?: boolean;
  } = {}
): AIOStreams {
  const provider = options.provider ?? 'cinemeta';
  const catalog = options.catalog ?? shelf;
  return {
    getUserData: () => data,
    getCatalogs: () => (options.hidden ? [] : [catalog]),
    findAddonCatalog: () => (options.unproven ? undefined : catalog),
    getAddon: () => ({
      preset: {
        id:
          provider === 'cinemeta'
            ? cine.instanceId
            : provider === 'custom'
              ? privatePreset.instanceId
              : kitsu.instanceId,
        type: provider,
      },
      enabled: true,
      library: options.library,
      manifestUrl:
        options.manifestUrl ??
        (provider === 'cinemeta'
          ? runtime.presets.cinemeta
          : runtime.presets.animeKitsu
        ).url[0] + '/manifest.json',
      headers: options.headers ?? { 'User-Agent': 'Venaryo test' },
      resources: ['catalog', 'meta'],
    }),
  } as unknown as AIOStreams;
}

beforeEach(() => {
  runtime.http.requestUrlMappings = {};
  runtime.http.hostnameUserAgentOverrides = {};
  runtime.http.addonProxy = [];
  runtime.presets.cinemeta.url = ['https://v3-cinemeta.strem.io'];
  runtime.resources.warm.enabled = true;
  runtime.resources.warm.scope = 'global';
  runtime.resources.warm.aliases = [];
  binding.state = null;
  binding.alias = null;
  binding.denied.clear();
  binding.reads = 0;
  binding.accessKey = null;
});

describe('public warm scope', () => {
  it('groups equivalent plans without carrying login, parent or private addon state', () => {
    const parent = account({
      accessKey: 'access-fixture',
      encryptedPassword: 'login-fixture',
    });
    const other = account({
      uuid: '02e8bfac-6157-4c13-9e67-d8dc26fa5a68',
      parentConfig: { uuid: parent.uuid!, password: 'parent-fixture' },
      presets: [
        { ...cine, options: { ...cine.options, name: 'Renamed' } },
        {
          ...privatePreset,
          options: { url: 'https://other.invalid/manifest.json' },
        },
      ],
      ip: '198.51.100.2',
    });

    expect(globalWarmConfigScope(parent)).toBeTruthy();
    expect(globalWarmConfigScope(parent)).toBe(globalWarmConfigScope(other));
    const safe = prepareGlobalWarmData(parent)!;
    expect(safe.presets).toEqual([
      { ...cine, options: { resources: ['catalog', 'meta'] } },
    ]);
    expect(safe.encryptedPassword).toBeUndefined();
    expect(safe.accessKey).toBeUndefined();
    expect(prepareGlobalWarmData(other)?.parentConfig).toBeUndefined();
    expect(prepareGlobalWarmData(other)?.ip).toBeUndefined();
    expect(
      globalWarmConfigScope(account({ presets: [privatePreset] }))
    ).toBeUndefined();
  });

  it('does not treat a child with different shelf rules as its parent', () => {
    const owner = account();
    expect(globalWarmConfigScope(owner)).not.toBe(
      globalWarmConfigScope(
        account({
          parentConfig: { uuid: owner.uuid! },
          catalogModifications: [
            { id: shelf.id, type: 'movie', enabled: false },
          ],
        })
      )
    );
    expect(globalWarmConfigScope(owner)).not.toBe(
      globalWarmConfigScope(
        account({
          catalogModifications: [
            { id: shelf.id, type: 'movie', onlyOnSearch: true },
          ],
        })
      )
    );
    expect(
      globalWarmConfigScope(account({ activeVariants: ['late-night'] }))
    ).toBeUndefined();
  });

  it('rejects unproven transport, preset override and contextual requests', () => {
    expect(
      prepareGlobalWarmData(
        account({
          presets: [
            {
              ...cine,
              options: { url: 'https://v3-cinemeta.strem.io@other.invalid' },
            },
          ],
        })
      )
    ).toBeNull();
    expect(
      prepareGlobalWarmData(account({ proxy: { enabled: true } }))
    ).toBeNull();
    runtime.http.requestUrlMappings[runtime.presets.cinemeta.url[0]] =
      'http://127.0.0.1:4477';
    expect(prepareGlobalWarmData(account())).toBeNull();
    runtime.http.requestUrlMappings = {};
    runtime.http.hostnameUserAgentOverrides['*.strem.io'] = '{configured}';
    expect(prepareGlobalWarmData(account())).toBeNull();
    runtime.http.hostnameUserAgentOverrides = {};
    runtime.http.addonProxy.push('http://proxy.invalid:3128');
    expect(prepareGlobalWarmData(account())).toBeNull();
    runtime.http.addonProxy = [];
    runtime.presets.cinemeta.url[0] = 'https://override.invalid';
    expect(prepareGlobalWarmData(account())).toBeNull();
  });

  it('restricts Kitsu to its known public browsing catalogs', () => {
    const data = account({ presets: [kitsu] });
    const catalog = {
      id: 'kitsu-1abcd.kitsu-anime-popular',
      type: 'anime',
      name: 'Public anime',
    };
    expect(prepareGlobalWarmData(data)?.presets?.[0].type).toBe('anime-kitsu');
    expect(
      publicWarmSource(
        engineOf(data, { provider: 'anime-kitsu', catalog }),
        catalog
      )?.provider
    ).toBe('anime-kitsu');
    const personalized = {
      ...catalog,
      id: 'kitsu-1abcd.kitsu-anime-last-videos',
    };
    expect(
      publicWarmSource(
        engineOf(data, { provider: 'anime-kitsu', catalog: personalized }),
        personalized
      )
    ).toBeUndefined();
  });

  it('indexes only safe semantic title fields and canonical posters', () => {
    const source = publicWarmSource(engineOf(account()), shelf)!;
    expect(publicWarmPreview(source, title)?.poster).toBe(title.poster);
    const unsafe = {
      ...title,
      poster: title.poster + '?token=private',
      ids: { imdb: 'tt9999999' },
      background: 'https://private.invalid/background',
    };
    expect(publicWarmPreview(source, unsafe)).not.toHaveProperty('ids');
    expect(publicWarmPreview(source, unsafe)).not.toHaveProperty('background');
    expect(publicWarmPreview(source, unsafe)?.poster).toBeUndefined();
    expect(
      publicWarmPreview(source, { ...title, id: 'opaque:private' })
    ).toBeUndefined();
    expect(
      publicWarmPreview(source, {
        ...title,
        behaviorHints: { defaultVideoId: 'private-episode' },
      })
    ).toBeUndefined();
  });
});

describe('shared provisional index', () => {
  it('reuses across equivalent accounts and preserves scope, provenance and auth fences', async () => {
    const index = new SearchIndex();
    const left = account();
    const right = account({ uuid: '7f59fd16-22c5-4ceb-8efb-a718cfe024ee' });
    index.addGlobal(
      globalWarmConfigScope(left)!,
      engineOf(left),
      shelf,
      [title],
      max,
      deadline()
    );
    const scope = globalWarmConfigScope(right)!;
    const find = (engine: AIOStreams, key = scope, permitted = () => true) =>
      index.findGlobal(key, engine, 'Silver Harp', max, Date.now(), permitted);
    expect((await find(engineOf(right))).map(({ id }) => id)).toEqual([
      title.id,
    ]);
    expect(await find(engineOf(right, { hidden: true }))).toEqual([]);
    expect(await find(engineOf(right, { unproven: true }))).toEqual([]);
    expect(
      await find(
        engineOf(right, {
          headers: {
            'User-Agent': 'Venaryo test',
            Authorization: 'fixture-only',
          },
        })
      )
    ).toEqual([]);
    expect(
      await find(
        engineOf(right, {
          manifestUrl:
            'https://v3-cinemeta.strem.io/manifest.json?token=fixture-only',
        })
      )
    ).toEqual([]);
    expect(
      await find(
        engineOf(right, {
          catalog: {
            ...shelf,
            extra: [{ name: 'genre', isRequired: true, options: ['Drama'] }],
          },
        })
      )
    ).toEqual([]);
    expect(await find(engineOf(right), 'different-plan')).toEqual([]);
    expect(await find(engineOf(right), scope, () => false)).toEqual([]);
    expect(index.noticeTargets('Silver Harp', ['approved'])).toEqual([]);
  });

  it('keeps alias-only rows separate and does not evict unrelated global entries', async () => {
    const index = new SearchIndex();
    const data = account();
    const scope = globalWarmConfigScope(data)!;
    index.addGlobal(scope, engineOf(data), shelf, [title], max, deadline());
    index.add(
      'approved',
      scope,
      [{ ...title, id: 'tt0000002' }],
      max,
      deadline()
    );
    expect(await index.find(scope, 'Silver Harp', ['other'], max)).toEqual([]);
    expect(
      (await index.find(scope, 'Silver Harp', ['approved'], max)).map(
        (i) => i.id
      )
    ).toEqual(['tt0000002']);
    expect(
      (await index.findGlobal(scope, engineOf(data), 'Silver Harp', max)).map(
        (i) => i.id
      )
    ).toEqual([title.id]);
    expect(
      index.noticeTargets('Silver Harp', ['approved']).map((t) => t.id)
    ).toEqual(['tt0000002']);
    expect(
      await index.findGlobal(
        scope,
        engineOf(data),
        'Silver Harp',
        max,
        deadline() + 100
      )
    ).toEqual([]);
  });

  it('keeps a bounded index without explicit aliases in global mode', () => {
    expect(indexBudget()).toBe(max);
    runtime.resources.warm.scope = 'aliases';
    expect(indexBudget()).toBe(0);
    runtime.resources.warm.aliases = ['approved'];
    expect(indexBudget()).toBe(max);
  });
});

describe('approved alias notice picker', () => {
  const catalog: Catalog = {
    id: 'private-1abcd.top',
    name: 'Featured',
    type: 'movie',
  };
  const selected = () => {
    runtime.resources.warm.aliases = ['approved'];
    const data = account();
    binding.alias = {
      uuid: data.uuid!,
      encryptedPassword: 'fixture-only-opaque',
    };
    binding.state = {
      revision: 'r1',
      parentUuid: 'parent-fixture',
      parentRevision: 'p1',
    };
    const scope = approvedNoticeScope(
      data.uuid!,
      binding.alias.encryptedPassword,
      'r1',
      'parent-fixture',
      'p1'
    );
    const engine = engineOf(data, { provider: 'custom', catalog });
    return { scope, data, engine };
  };
  it('preserves custom canonical title notices only for the approved admin scope', async () => {
    const { scope, engine, data } = selected();
    const index = new SearchIndex();
    index.addApprovedNotice(
      'approved',
      scope,
      engine,
      catalog,
      [
        {
          ...title,
          id: 'tmdb:12345',
          poster: 'https://private.invalid/secret',
        },
      ],
      max,
      deadline()
    );
    expect(
      await index.approvedNoticeTargets('Silver Harp', ['approved'])
    ).toEqual([
      {
        kind: 'movie',
        provider: 'tmdb',
        id: '12345',
        year: 2026,
        label: title.name,
      },
    ]);
    expect(index.noticeTargets('Silver Harp', ['approved'])).toEqual([]);
    expect(await index.find(scope, 'Silver Harp', ['approved'], max)).toEqual(
      []
    );
    expect(
      await index.findGlobal(
        globalWarmConfigScope(data)!,
        engineOf(data),
        'Silver Harp',
        max
      )
    ).toEqual([]);
    expect(
      await index.approvedNoticeTargets('Silver Harp', ['unapproved'])
    ).toEqual([]);
    runtime.resources.warm.aliases = [];
    expect(
      await index.approvedNoticeTargets('Silver Harp', ['approved'])
    ).toEqual([]);
  });
  it('invalidates notice-only data on credential, parent revision, policy, or alias changes', async () => {
    const { scope, engine } = selected();
    const index = new SearchIndex();
    index.addApprovedNotice(
      'approved',
      scope,
      engine,
      catalog,
      [title],
      max,
      deadline()
    );
    const find = () => index.approvedNoticeTargets('Silver Harp', ['approved']);
    expect(await find()).toHaveLength(1);
    binding.state!.parentRevision = 'p2';
    expect(await find()).toEqual([]);
    binding.state!.parentRevision = 'p1';
    binding.denied.add('parent-fixture');
    expect(await find()).toEqual([]);
    binding.denied.clear();
    binding.accessKey = 'rotated-fixture';
    expect(await find()).toEqual([]);
    binding.accessKey = null;
    const previous = binding.alias!;
    binding.alias = { ...previous, encryptedPassword: 'new-opaque' };
    expect(await find()).toEqual([]);
    binding.alias = { ...previous, uuid: 'another-fixture' };
    expect(await find()).toEqual([]);
    binding.alias = null;
    expect(await find()).toEqual([]);
  });
  it('does not admit personal shelves, hidden owners, library providers, unknown IDs or expired writes', async () => {
    const { scope, engine, data } = selected();
    const index = new SearchIndex();
    const personal = { ...catalog, name: 'My List' };
    for (const [candidateEngine, candidateCatalog] of [
      [engineOf(data, { provider: 'custom', catalog: personal }), personal],
      [engineOf(data, { provider: 'custom', catalog, library: true }), catalog],
      [
        engineOf(account({ profiles: [{ id: '', hidden: true }] }), {
          provider: 'custom',
          catalog,
        }),
        catalog,
      ],
      [engineOf(data, { provider: 'custom', catalog, hidden: true }), catalog],
      [
        engineOf(data, { provider: 'custom', catalog, unproven: true }),
        catalog,
      ],
    ] as const) {
      index.addApprovedNotice(
        'approved',
        scope,
        candidateEngine,
        candidateCatalog,
        [title],
        max,
        deadline()
      );
    }
    index.addApprovedNotice(
      'approved',
      scope,
      engine,
      catalog,
      [{ ...title, id: 'opaque:custom' }],
      max,
      deadline()
    );
    index.addApprovedNotice(
      'approved',
      scope,
      engine,
      catalog,
      [title],
      max,
      Date.now() - 1
    );
    expect(
      await index.approvedNoticeTargets('Silver Harp', ['approved'])
    ).toEqual([]);
    expect(index.stats().indexedTitles).toBe(0);
  });
  it('respects the shorter confirmed native expiry rather than wildcard settings', async () => {
    const { scope, engine, data } = selected();
    const index = new SearchIndex();
    const expires = Date.now() + 1000;
    index.addApprovedNotice(
      'approved',
      scope,
      engine,
      catalog,
      [title],
      max,
      expires
    );
    index.addGlobal(
      globalWarmConfigScope(data)!,
      engineOf(data),
      shelf,
      [title],
      max,
      expires
    );
    expect(
      await index.findGlobal(
        globalWarmConfigScope(data)!,
        engineOf(data),
        'Silver Harp',
        max,
        expires + 1
      )
    ).toEqual([]);
    expect(index.stats().indexedTitles).toBe(0);
  });
});
