import { describe, expect, it } from 'vitest';
import { VerifiedPublicWarmQueue } from './cache-warm-pending.js';

const first = { type: 'movie', id: 'tt0000001' };
const second = { type: 'series', id: 'tt0000002' };

describe('verified public metadata continuation', () => {
  it('keeps one-request-pass work in order and consumes each title once', () => {
    const queue = new VerifiedPublicWarmQueue();
    const policy = {};
    queue.usePolicy(policy, 0);
    // The sole request in this pass was the catalog; neither candidate
    // could be fetched yet. Equivalent saved configs use the same scope.
    queue.add('shared', [first, second, first], 1000, 0);
    queue.usePolicy(policy, 0);
    expect(queue.peek('shared', 1, 1)).toEqual([first]);
    expect(queue.take('shared', first, 1)).toBe(true);
    expect(queue.take('shared', first, 1)).toBe(false);
    expect(queue.peek('shared', 1, 2)).toEqual([second]);
    expect(queue.take('shared', second, 2)).toBe(true);
    expect(queue.peek('shared', 1, 3)).toEqual([]);
  });

  it('rejects uncanonical IDs, expires work, and isolates effective scopes', () => {
    const queue = new VerifiedPublicWarmQueue();
    queue.usePolicy({});
    queue.add('a', [first, { type: 'movie', id: 'tt_private' }], 10, 0);
    expect(queue.peek('b', 10, 1)).toEqual([]);
    expect(queue.peek('a', 10, 9)).toEqual([first]);
    expect(queue.take('a', first, 10)).toBe(false);
    expect(queue.peek('a', 10, 11)).toEqual([]);
  });

  it('invalidates work on policy changes including a return to an old snapshot', () => {
    const queue = new VerifiedPublicWarmQueue();
    const old = {};
    queue.usePolicy(old);
    queue.add('same', [first], 1000, 0);
    queue.usePolicy({});
    queue.usePolicy(old);
    expect(queue.peek('same', 10, 1)).toEqual([]);
  });

  it('bounds groups and titles without dropping first verified candidates within a group', () => {
    const queue = new VerifiedPublicWarmQueue();
    queue.usePolicy({});
    const titles = Array.from({ length: 200 }, (_, i) => ({
      type: 'movie',
      id: `tt${String(i).padStart(7, '0')}`,
    }));
    for (let i = 0; i < 70; i++) queue.add(String(i), titles, 1000, 0);
    expect(queue.peek('0', 200, 1)).toEqual([]);
    expect(queue.peek('69', 200, 1)).toEqual(titles.slice(0, 128));
  });
});
