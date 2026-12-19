import { expect, it, vi } from 'vitest';
import { updates, sendDigest, validWebhook } from './catalog-digest.js';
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
