import { expect, it, vi } from 'vitest';
import {
  updates,
  sendDigest,
  validWebhook,
  webhookList,
  selectReleases,
} from './catalog-digest.js';
const url =
  'https://discord.com/api/webhooks/123456789012345678/' + 'x'.repeat(60);
it('baselines each shelf, deduplicates and detects a new episode', () => {
  const page = (id: string) =>
    new Map([['show', [{ id, line: 'Episode ' + id }]]]);
  const first = updates(
    { scope: 'test', seen: [], initialized: [] },
    page('1')
  );
  expect(first.lines).toEqual([]);
  const fresh = updates(first.state, page('2'));
  expect(fresh.lines).toEqual(['Episode 2']);
  expect(updates(fresh.state, page('2')).lines).toEqual([]);
});
it('only posts a bounded digest to Discord without redirects or mentions', async () => {
  const send = vi.fn(
    async (_url: any, _options: any) => new Response(null, { status: 204 })
  );
  await sendDigest(url, ['@everyone'], send);
  expect(send.mock.calls[0][1].redirect).toBe('error');
  expect(JSON.parse(send.mock.calls[0][1].body).allowed_mentions.parse).toEqual(
    []
  );
  expect(
    validWebhook(url.replace('discord.com', 'discord.com.example.com'))
  ).toBe(false);
  await expect(
    sendDigest('http://localhost', ['test'], send)
  ).rejects.toThrow();
  expect(send).toHaveBeenCalledTimes(1);
});

it('recognizes an episode released during rotation without replaying an older season', () => {
  const prior = { scope: 'test', seen: [], initialized: [], started: 100 };
  const groups = new Map([
    [
      'first lookup',
      [
        { id: 'old', line: 'S1E1', released: 50 },
        { id: 'current', line: 'S2E1', released: 150 },
        { id: 'undated', line: 'special' },
      ],
    ],
  ]);
  const fresh = updates(prior, groups);
  expect(fresh.lines).toEqual(['S2E1']);
  expect(updates(fresh.state, groups).lines).toEqual([]);
});

it('a newly added shelf cannot mask an update on a known shelf', () => {
  const entry = { id: 'same', line: 'Film' };
  const groups = new Map([
    ['mixed', [entry]],
    ['movies', [entry]],
    ['recent', [entry]],
  ]);
  const result = updates(
    { scope: 'test', seen: [], initialized: ['movies', 'recent'] },
    groups
  );
  expect(result.lines).toEqual(['Film']);
});

import { buildEmbeds } from './catalog-embeds.js';
it('links the episode, drops private artwork and preserves native embeds', async () => {
  const link = 'https://example.org/jellyfin/web/#/item/a1' + '0'.repeat(30);
  const send = vi.fn(
    async (_url: Parameters<typeof fetch>[0], _options?: RequestInit) =>
      Response.json({ id: '1', embeds: [{}] })
  );
  const result = await sendDigest(
    url,
    [
      {
        id: 'one',
        line: 'One',
        card: () => ({
          title: 'Example · S1E4',
          category: 'Episódios',
          subtitle: 'Episode 4',
          link,
          poster: 'https://image.tmdb.org/t/p/w500/test.jpg',
          backdrop: 'https://image.tmdb.org/private.jpg?key=secret',
        }),
      },
    ],
    send,
    true
  );
  const payload = JSON.parse(String(send.mock.calls[0][1]?.body));
  expect(payload.flags).toBeUndefined();
  expect(payload.embeds[0].url).toBe(link);
  expect(payload.embeds[0].thumbnail.url).toContain('image.tmdb.org');
  expect(payload.embeds[0].image).toBeUndefined();
  expect(payload.embeds[0].author.name).toContain('24 HORAS');
  expect(result).toEqual({ confirmed: true, embeds: 1 });
});
it('keeps a busy day under Discord limits and ignores untrusted links', () => {
  const cards = buildEmbeds(
    Array.from({ length: 300 }, (_, i) => ({
      category: 'Séries',
      link: 'https://example.org/secret',
      title: 'X'.repeat(110) + i,
      poster: 'https://localhost/private.png',
    })),
    true
  );
  expect(cards.length).toBeLessThanOrEqual(10);
  expect(JSON.stringify(cards)).not.toContain('secret');
  expect(JSON.stringify(cards)).not.toContain('localhost');
  expect(
    cards.reduce(
      (n, e) =>
        n +
        e.title.length +
        (e.description?.length ?? 0) +
        (e.author?.name.length ?? 0) +
        (e.footer?.text.length ?? 0),
      0
    )
  ).toBeLessThanOrEqual(6000);
  expect(cards.at(-1)?.footer?.text).toContain('Mais');
});

it('keeps one episode across duplicate feeds and suppresses its parent and stale rows', () => {
  const now = Date.now();
  const title = {
    id: 'title',
    line: 'Show',
    show: 'show',
    released: now - 1000,
  };
  const ep = {
    ...title,
    episode: 12,
    id: 'ep',
    line: 'Show S1E12',
    aliases: ['same-slot'],
  };
  const rows = [
    title,
    ep,
    { ...ep, id: 'second' },
    { ...ep, id: 'old', aliases: [], released: now - 86400000 },
    { ...ep, id: 'unknown', aliases: [], released: undefined },
  ];
  expect(selectReleases(rows, now)).toEqual([ep]);
  const initial = { scope: 's', seen: [], initialized: ['shelf'] };
  const result = updates(initial, new Map([['shelf', rows]]), now);
  expect(result.lines).toEqual([ep.line]);
  expect(
    updates(result.state, new Map([['shelf', [{ ...ep, id: 'third' }]]]), now)
      .entries
  ).toEqual([]);
  expect(selectReleases([title], now)).toEqual([title]);
});
it('reads a legacy webhook, deduplicates URLs and rejects an unsafe destination', () => {
  expect(webhookList(url)).toEqual([url]);
  expect(webhookList([url, url].join('\n'))).toEqual([url]);
  expect(() => webhookList(url + '\nhttp://localhost')).toThrow();
  expect(() =>
    webhookList(Array.from({ length: 11 }, (_, i) => url + i).join('\n'))
  ).toThrow();
});
