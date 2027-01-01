import { describe, expect, it, vi } from 'vitest';
import { CacheWarmSweep } from './cache-warm-sweep.js';

function fixtures(groups: [string, string | null][]) {
  const rows = new Map(groups);
  const list = vi.fn(async (after: string, limit: number) =>
    [...rows.keys()]
      .sort()
      .filter((key) => key > after)
      .slice(0, limit)
  );
  const read = vi.fn(async (id: string) => {
    const key = rows.get(id);
    return key ? { id, key } : null;
  });
  const sweep = new CacheWarmSweep<{ id: string; key: string }>();
  const next = (stopped = () => false) => sweep.next(list, read, stopped);
  return { rows, list, read, next };
}

describe('global cache warm discovery', () => {
  it('rotates effective groups, not inheriting accounts', async () => {
    const { next, read } = fixtures([
      ['a', 'shared'],
      ['b', 'shared'],
      ['c', 'shared'],
      ['d', 'other'],
    ]);
    expect(await next()).toEqual({ id: 'a', key: 'shared' });
    expect(await next()).toEqual({ id: 'd', key: 'other' });
    expect(await next()).toEqual({ id: 'a', key: 'shared' });
    expect(read.mock.calls.flat()).toEqual(['a', 'b', 'c', 'd', 'a']);
  });

  it('picks up new and changed configurations without a restart', async () => {
    const { next, rows } = fixtures([
      ['b', 'shared'],
      ['c', 'shared'],
      ['d', null],
    ]);
    expect((await next())?.id).toBe('b');
    rows.set('c', 'changed');
    rows.set('a', 'new earlier member');
    expect((await next())?.id).toBe('c');
    expect(await next()).toBeNull();
    expect((await next())?.id).toBe('a');
  });

  it('caps discovery and continues after unavailable rows', async () => {
    const ids = Array.from({ length: 32 }, (_, i) =>
      String(i).padStart(2, '0')
    );
    const { next, read } = fixtures(
      ids.map((id) => [id, id === '09' ? 'available' : null])
    );
    expect(await next()).toBeNull();
    expect(read).toHaveBeenCalledTimes(8);
    expect((await next())?.id).toBe('09');
    expect(read).toHaveBeenCalledTimes(10);
  });

  it('retains an available group while scanning many duplicates', async () => {
    const { next, read } = fixtures(
      Array.from({ length: 10 }, (_, i) => [String(i), i < 9 ? 'a' : 'b'])
    );
    expect((await next())?.id).toBe('0');
    expect((await next())?.id).toBe('1');
    expect(read).toHaveBeenCalledTimes(9);
    expect((await next())?.id).toBe('9');
  });

  it('honors the deadline before loading another configuration', async () => {
    const { next, read } = fixtures([
      ['a', null],
      ['b', 'b'],
    ]);
    expect(await next(() => read.mock.calls.length >= 1)).toBeNull();
    expect(read.mock.calls.flat()).toEqual(['a']);
    expect((await next())?.id).toBe('b');
  });
});
