import { catalogProjection, publishCatalogTitle } from './catalog.js';
const snapshots = new Map<string, unknown>();
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { publicTitleActions } from './app-link.js';
import express from 'express';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@aiostreams/core', () => ({
  Cache: { getInstance: () => snapshots },
  config: {
    branding: { publicTitlePages: false },
    jellyfin: { enabled: true },
    bootstrap: { baseUrl: 'https://public.example.test' },
  },
  encodeItemId: () => 'a111010000000207e5ffffffff000000',
}));
import {
  createPublicTitleRouter,
  publicTitlesEnabled,
  titlePageOrigin,
} from './index.js';
import {
  createTitleLookup,
  fetchTitle,
  MetadataBusy,
  projectTitle,
  titleKey,
} from './metadata.js';

const key = { kind: 'series', id: 'tt0944947' } as const;
const fixture = {
  meta: {
    ...key,
    type: key.kind,
    name: 'Fixture <script>not executable</script>',
    description: 'A description "quoted" & safe',
    releaseInfo: '2020–2022',
    imdbRating: '8.2',
    runtime: '42 min',
    poster: 'https://images.metahub.space/poster/small/tt0944947/img',
    background: 'https://images.metahub.space/background/medium/tt0944947/img',
    genres: ['Drama'],
    cast: ['A person'],
    videos: [
      {
        season: 2,
        episode: 1,
        name: 'Later episode',
        streams: [{ url: 'https://private.example.test/secret' }],
      },
      {
        season: 1,
        episode: 1,
        name: 'First episode',
        thumbnail: 'https://private.example.test/secret-image',
      },
      { season: 1, episode: 1, name: 'Duplicate' },
      { season: -1, episode: 4, name: 'Invalid' },
    ],
    streams: [{ url: 'https://private.example.test/secret' }],
    userData: { token: 'secret-profile-token' },
    links: [{ url: 'https://private.example.test/secret' }],
  },
};
const title = projectTitle(fixture, key)!;
describe('public title metadata boundary', () => {
  it('projects only public fields, verifies identity and bounds episodes', () => {
    expect(title.episodes.map((e) => [e.season, e.episode, e.title])).toEqual([
      [1, 1, 'First episode'],
      [2, 1, 'Later episode'],
    ]);
    expect(JSON.stringify(title)).not.toContain('private.example');
    expect(JSON.stringify(title)).not.toContain('secret-profile-token');
    expect(
      projectTitle(fixture, { kind: 'movie', id: key.id })
    ).toBeUndefined();
    expect(
      projectTitle(fixture, { kind: 'series', id: 'tt0000001' })
    ).toBeUndefined();
    expect(
      projectTitle(
        {
          meta: {
            ...fixture.meta,
            poster:
              'https://images.metahub.space/poster/small/tt0944947/img?token=private',
            background: 'http://127.0.0.1/x',
          },
        },
        key
      )
    ).toMatchObject({ poster: undefined, background: undefined });
    const large = projectTitle(
      {
        meta: {
          ...fixture.meta,
          videos: Array.from({ length: 501 }, (_, i) => ({
            season: 1,
            episode: i + 1,
            name: 'Fixture',
          })),
        },
      },
      key
    );
    expect(large?.episodes.length).toBe(500);
    expect(large?.truncated).toBe(true);
    expect(titleKey('series', 'tt00000001')).toBeUndefined();
    expect(titleKey('series', 'tt1234567890')).toEqual({
      kind: 'series',
      id: 'tt1234567890',
    });
  });
  it('requests only a fixed metadata URL without credentials or redirects', async () => {
    const request = vi.fn(
      async () =>
        new Response(JSON.stringify(fixture), {
          headers: { 'content-type': 'application/json' },
        })
    );
    expect(await fetchTitle(key, request as typeof fetch)).toEqual(title);
    expect(request).toHaveBeenCalledWith(
      'https://v3-cinemeta.strem.io/meta/series/tt0944947.json',
      expect.objectContaining({
        redirect: 'error',
        headers: { Accept: 'application/json' },
        signal: expect.any(AbortSignal),
      })
    );
    await expect(
      fetchTitle(
        key,
        async () =>
          new Response('x'.repeat(1024 * 1024 + 1), {
            headers: { 'content-type': 'application/json' },
          })
      )
    ).rejects.toThrow();
    await expect(
      fetchTitle(
        key,
        async () =>
          new Response('<html>', { headers: { 'content-type': 'text/html' } })
      )
    ).rejects.toThrow();
    await expect(
      fetchTitle(key, async () => new Response('', { status: 404 }))
    ).resolves.toBeUndefined();
    await expect(
      fetchTitle(key, async () => new Response('', { status: 503 }))
    ).rejects.toThrow();
  });
  it('bounds concurrent distinct lookups and coalesces the same key; expires cache', async () => {
    let time = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const loader = vi.fn(async () => {
      await gate;
      return title;
    });
    const lookup = createTitleLookup(loader, () => time);
    const pending = [
      lookup(key),
      lookup(key),
      ...['tt0000001', 'tt0000002', 'tt0000003'].map((id) =>
        lookup({ kind: 'movie', id })
      ),
    ];
    await expect(
      lookup({ kind: 'movie', id: 'tt0000004' })
    ).rejects.toBeInstanceOf(MetadataBusy);
    release();
    await Promise.all(pending);
    expect(loader).toHaveBeenCalledTimes(4);
    await lookup(key);
    expect(loader).toHaveBeenCalledTimes(4);
    time = 301_000;
    await lookup(key);
    expect(loader).toHaveBeenCalledTimes(5);
  });
});
describe('public title HTML route', () => {
  it('is opt-in, ignores forwarded origin and queries, and exposes no media data', async () => {
    expect(publicTitlesEnabled()).toBe(false);
    for (const origin of [
      'https://u:p@example.test',
      'https://example.test/private',
      'https://example.test/?token=secret',
      'javascript:alert(1)',
    ])
      expect(titlePageOrigin(origin)).toBeUndefined();
    let enabled = false;
    const lookup = vi.fn(async () => title);
    const app = express();
    const itemId = vi.fn(() => 'a121020000000e6b33ffffffff000000');
    app.use(
      '/title',
      createPublicTitleRouter({
        enabled: () => enabled,
        origin: () => 'https://public.example.test',
        lookup,
        itemId,
      })
    );
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const root = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
    try {
      const url = root + '/title/series/tt0944947';
      expect((await fetch(url)).status).toBe(404);
      expect(lookup).not.toHaveBeenCalled();
      const id = 'b27e2f1f7c6719814948d7eb75fc4da0';
      const projected = catalogProjection(
        {
          ...fixture.meta,
          id: 'afhd:123',
          name: 'Anime de teste',
          poster: 'https://image.tmdb.org/t/p/w500/abc.jpg',
          background: 'https://private.example/?token=secret',
          streams: [{ url: 'secret' }],
        },
        'series'
      )!;
      const token = await publishCatalogTitle(projected, id);
      const catalog = root + '/title/catalog/' + token;
      expect((await fetch(catalog)).status).toBe(404);
      enabled = true;
      const shared = await fetch(catalog);
      expect(shared.status).toBe(200);
      const body = await shared.text();
      expect(body).toContain('Anime de teste');
      expect(body).toContain('Temporada 2');
      expect(body).toContain('venaryoTitle=' + id);
      expect(body).toContain('https://image.tmdb.org/t/p/w500/abc.jpg');
      expect(body).not.toMatch(/afhd:123|secret|private.example/);
      expect((await fetch(catalog + 'x')).status).toBe(404);
      for (const suffix of [
        '/title/series/https%3A%2F%2Fprivate.example.test',
        '/title/episode/tt0944947',
        '/title/series/tt0944947/stream',
      ]) {
        expect((await fetch(root + suffix)).status).toBe(404);
      }
      expect(lookup).not.toHaveBeenCalled();
      const response = await fetch(url + '?next=https://private.example.test', {
        headers: {
          Host: 'untrusted.example.test',
          'X-Forwarded-Host': 'untrusted.example.test',
          Cookie: 'session=secret',
          Authorization: 'Bearer secret',
        },
      });
      expect(response.status).toBe(200);
      expect(response.headers.get('x-robots-tag')).toBe('noindex, nofollow');
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(response.headers.get('content-security-policy')).toContain(
        "frame-ancestors 'none'"
      );
      const html = await response.text();
      expect(html).toContain(
        'https://public.example.test/title/series/tt0944947'
      );
      expect(html).toContain('&lt;script&gt;not executable&lt;/script&gt;');
      expect(html).toContain('property="og:image"');
      expect(html).toContain(
        '/jellyfin/web/?venaryoTitle=a121020000000e6b33ffffffff000000'
      );
      expect(html).toContain('Temporada 2');
      expect(html).not.toMatch(/<details[^>]* open/);
      expect(html).toContain('name="twitter:card"');
      expect(html).toContain('property="og:type" content="video.tv_show"');
      const schema = html.match(
        /<script type="application\/ld\+json">([^<]+)<\/script>/
      );
      expect(JSON.parse(schema![1])).toMatchObject({
        '@type': 'TVSeries',
        name: fixture.meta.name,
        url: 'https://public.example.test/title/series/tt0944947',
      });
      expect(html).not.toContain('private.example');
      expect(html).not.toContain('untrusted.example');
      expect(html).not.toContain('secret');
      expect(itemId).toHaveBeenCalledWith({
        k: 'series',
        t: 'series',
        i: 'tt0944947',
      });
      expect((await fetch(url, { method: 'POST' })).status).toBe(404);
      expect((await fetch(url, { method: 'HEAD' })).status).toBe(200);
      lookup.mockRejectedValueOnce(new Error('private upstream detail'));
      const unavailable = await fetch(url);
      expect(unavailable.status).toBe(503);
      expect(await unavailable.text()).not.toContain('private upstream detail');
    } finally {
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});

const androidChrome =
  'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const macSafari =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.3 Safari/605.1.15';

describe('public title native app action', () => {
  const origin = 'https://public.example.test';
  const id = 'a121020000000e6b33ffffffff000000';
  const catalogId = 'b27e2f1f7c6719814948d7eb75fc4da0';
  const target = (id: string) =>
    '//item/' + id + '?server=' + encodeURIComponent(origin) + '&shared=1';
  const login = (id: string) => '/jellyfin/web/?venaryoTitle=' + id;
  const action = (html: string) =>
    html
      .match(/<a [^>]*id="open-app"[^>]*href="([^"]+)"/)?.[1]
      ?.replaceAll('&amp;', '&');

  it('does not encode credentials, fragments or invalid item IDs', () => {
    for (const invalid of [
      'https://user:secret@public.example.test/title/movie/tt3567288',
      'https://public.example.test/title/movie/tt3567288?token=secret',
      'https://public.example.test/title/movie/tt3567288#fragment',
      'javascript:alert(1)',
      'not a URL',
    ])
      expect(publicTitleActions(invalid, id, androidChrome)).toEqual({
        login: login(id),
      });
    for (const invalid of [
      id + '\n',
      '<script>',
      id.slice(2),
      id.toUpperCase(),
    ])
      expect(() =>
        publicTitleActions(
          origin + '/title/movie/tt3567288',
          invalid,
          androidChrome
        )
      ).toThrow('Invalid title identity');
  });

  it('renders scoped links only for recognized non-TV clients on both public routes', async () => {
    const app = express();
    app.use(
      '/title',
      createPublicTitleRouter({
        enabled: () => true,
        origin: () => origin,
        lookup: async () => title,
        itemId: () => id,
      })
    );
    const token = await publishCatalogTitle(title, catalogId);
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const root = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
    const request = async (
      userAgent: string,
      path = '/title/series/tt0944947'
    ) => {
      const res = await fetch(root + path + '?token=fixture-secret', {
        headers: {
          Host: 'untrusted.example.test',
          'X-Forwarded-Host': 'untrusted.example.test',
          'User-Agent': userAgent,
          Cookie: 'session=fixture-secret',
          Authorization: 'Bearer fixture-secret',
        },
      });
      expect(res.status).toBe(200);
      expect(res.headers.get('cache-control')).toBe('no-store');
      const html = await res.text();
      expect(html).toContain('Entrar para assistir');
      expect(html).not.toMatch(/untrusted\.example|fixture-secret/);
      return html;
    };
    try {
      for (const [path, itemId] of [
        ['/title/series/tt0944947', id],
        ['/title/catalog/' + token, catalogId],
      ]) {
        const html = await request(androidChrome, path);
        const href = action(html);
        expect(html).toContain('href="' + login(itemId) + '"');
        expect(html).toContain('Abrir no app</a>');
        expect(href).toBe(
          'intent:' +
            target(itemId) +
            '#Intent;scheme=aiostreams;package=io.github.isyuricunha.venaryo;S.browser_fallback_url=' +
            encodeURIComponent(origin + login(itemId)) +
            ';end'
        );
        expect(href).not.toContain(token);
      }

      for (const [platform, ua] of [
        [
          'android',
          'Mozilla/5.0 (Android 14; Mobile; rv:130.0) Gecko/130.0 Firefox/130.0',
        ],
        [
          'android',
          'Mozilla/5.0 (Android 14; Tablet; rv:130.0) Gecko/130.0 Firefox/130.0',
        ],
        [
          'android',
          'Mozilla/5.0 (Linux; Android 11; KFTRWI) AppleWebKit/537.36 Silk/124.5.2 Safari/537.36',
        ],
        [
          'windows',
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0',
        ],
        ['macos', macSafari],
        [
          'linux',
          'Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Gecko/20100101 Firefox/130.0',
        ],
      ]) {
        const html = await request(ua);
        expect(html).toContain('data-platform="' + platform + '"');
        expect(action(html)).toBe('aiostreams:' + target(id));
        if (platform === 'macos') {
          // iPadOS desktop browsing sends this same UA. The small client
          // guard must opt a non-touch Mac into the action before showing it.
          expect(html).toMatch(/<a [^>]*id="open-app"[^>]* hidden>/);
          expect(html).toContain('navigator.maxTouchPoints');
        }
      }

      const reducedTablet = await request(
        'Mozilla/5.0 (Linux; Android 10; K) Chrome/131.0.0.0 Safari/537.36'
      );
      expect(reducedTablet).toMatch(
        /<a [^>]*id="open-app"[^>]* data-guard="tablet-touch" hidden>/
      );
      expect(action(reducedTablet)).toMatch(/^intent:/);

      for (const ua of [
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Version/18.0 Mobile/15E148 Safari/604.1',
        'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) Version/18.0 Mobile/15E148 Safari/604.1',
        'Mozilla/5.0 (Windows Phone 10.0; Android 6.0.1; Microsoft) Mobile Safari/537.36',
        'Mozilla/5.0 (X11; CrOS x86_64 15917.0.0) Chrome/129.0.0.0',
        'Mozilla/5.0 (Linux; Android 9; AFTB Build/NS6264) Chrome/110.0.0.0 Mobile Safari/537.36 cordova-amazon-fireos/3.4.0',
        'Mozilla/5.0 (Linux; Android 11; AFTMM) Chrome/110.0.0.0 Mobile Safari/537.36',
        'Mozilla/5.0 (Linux; Android 12; Android TV) Chrome/110.0.0.0 Mobile Safari/537.36',
        'Mozilla/5.0 (Linux; U; Android 12; Mobile; Chromecast) Chrome/80.0.3987.0 CrKey/1.54',
        'Mozilla/5.0 (SMART-TV; Linux; Tizen 7.0) AppleWebKit/537.36',
        'Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.41',
        'Roku/DVP-12.0 (12.0.0.4182-CR)',
        'Mozilla/5.0 (X11; Linux x86_64) HbbTV/1.6.1',
        'AppleTV11,1/17.1',
        'Mozilla/5.0 (PlayStation 5) AppleWebKit/605.1.15',
        'Unknown "><script>fixture-ua</script>',
        '',
      ]) {
        const html = await request(ua);
        expect(html).toContain('href="' + login(id) + '"');
        expect(html).not.toContain('id="open-app"');
        expect(html).not.toContain('fixture-ua');
        expect(action(html)).toBeUndefined();
      }
    } finally {
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});
