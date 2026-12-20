import { PassThrough, Readable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { relayRange, openRelayRange } from './venaryo-progressive-relay.js';

describe('progressive relay range contract', () => {
  it('supports full, bounded, open-ended and suffix ranges', () => {
    expect(relayRange(100, undefined)).toEqual({
      start: 0,
      end: 100,
      partial: false,
    });
    expect(relayRange(100, 'bytes=10-19')).toEqual({
      start: 10,
      end: 20,
      partial: true,
    });
    expect(relayRange(100, 'bytes=90-')).toEqual({
      start: 90,
      end: 100,
      partial: true,
    });
    expect(relayRange(100, 'bytes=-20')).toEqual({
      start: 80,
      end: 100,
      partial: true,
    });
    expect(relayRange(100, 'bytes=95-999')).toEqual({
      start: 95,
      end: 100,
      partial: true,
    });
    expect(relayRange(100, 'bytes=-999')).toEqual({
      start: 0,
      end: 100,
      partial: true,
    });
    for (const invalid of [
      'bytes=100-',
      'bytes=9-8',
      'bytes=-0',
      'bytes=0-1,3-4',
      'bytes=0-9007199254740992',
      'bytes=-',
      'items=0-1',
    ]) {
      expect(relayRange(100, invalid)).toBeUndefined();
    }
  });
  it('streams bounded chunks without rewriting bytes', async () => {
    const data = Buffer.alloc(9 * 1024 * 1024, 0x45);
    const open = vi.fn(async (start: number, end: number) =>
      Readable.from([data.subarray(start, end)])
    );
    const stream = await openRelayRange(
      { size: data.length, open },
      relayRange(data.length, 'bytes=5-')!,
      new AbortController().signal
    );
    expect(open).toHaveBeenCalledTimes(1);
    expect(Buffer.concat(await stream.toArray()).equals(data.subarray(5))).toBe(
      true
    );
    expect(open).toHaveBeenCalledTimes(3);
    expect(open.mock.calls.every(([a, b]) => b - a <= 4 * 1024 * 1024)).toBe(
      true
    );
  });
  it('rechecks entitlement before subsequent upstream ranges', async () => {
    const open = vi.fn(async (start: number, end: number) =>
      Readable.from([Buffer.alloc(end - start)])
    );
    const size = 5 * 1024 * 1024;
    const allowed = vi.fn(async () => false);
    const stream = await openRelayRange(
      { size, open },
      relayRange(size, undefined)!,
      new AbortController().signal,
      allowed
    );
    await expect(stream.toArray()).rejects.toThrow('Media session ended');
    expect(allowed).toHaveBeenCalledOnce();
    expect(open).toHaveBeenCalledOnce();
  });
  it('closes an unused first range on cancellation', async () => {
    const upstream = Readable.from([Buffer.alloc(10)]);
    const controller = new AbortController();
    const stream = await openRelayRange(
      { size: 10, open: async () => upstream },
      relayRange(10, undefined)!,
      controller.signal
    );
    controller.abort();
    await new Promise<void>((resolve) => stream.once('close', resolve));
    expect(upstream.destroyed).toBe(true);
  });
  it('never attributes a cancelled downstream request or denied continuation to upstream I/O', async () => {
    const failed = vi.fn();
    const size = 4 * 1024 * 1024 + 2;
    const stream = await openRelayRange(
      {
        size,
        open: async (start, end) => Readable.from([Buffer.alloc(end - start)]),
      },
      relayRange(size, undefined)!,
      new AbortController().signal,
      async () => false,
      failed
    );
    await expect(stream.toArray()).rejects.toThrow('Media session ended');
    expect(failed).not.toHaveBeenCalled();

    const cancelled = new AbortController();
    const closed = await openRelayRange(
      { size: 2, open: async () => Readable.from([Buffer.alloc(2)]) },
      relayRange(2, undefined)!,
      cancelled.signal,
      undefined,
      failed
    );
    const done = new Promise<void>((resolve) => closed.once('close', resolve));
    cancelled.abort();
    await done;
    expect(failed).not.toHaveBeenCalled();
  });
  it('identifies a reader failure after successful open without emitting its error text', async () => {
    const error = new Error('private-origin-message');
    const failed = vi.fn();
    async function* broken() {
      yield Buffer.alloc(1);
      throw error;
    }
    const stream = await openRelayRange(
      { size: 2, open: async () => Readable.from(broken()) },
      relayRange(2, undefined)!,
      new AbortController().signal,
      undefined,
      failed
    );
    await expect(stream.toArray()).rejects.toThrow(error);
    expect(failed.mock.calls).toEqual([[]]);
  });
  it('reports a premature upstream close even if the reader supplied no error', async () => {
    const source = new PassThrough();
    const failed = vi.fn();
    const stream = await openRelayRange(
      { size: 5, open: async () => source },
      relayRange(5, undefined)!,
      new AbortController().signal,
      undefined,
      failed
    );
    const reading = stream.toArray();
    source.write(Buffer.from('a'));
    setImmediate(() => source.destroy());
    await expect(reading).rejects.toThrow();
    expect(failed.mock.calls).toEqual([[]]);
  });
  it('handles an upstream error before the authorized response begins consuming bytes', async () => {
    const source = new PassThrough();
    const failure = new Error('fixture reader closed before first byte');
    const report = vi.fn();
    const stream = await openRelayRange(
      { size: 5, open: async () => source },
      relayRange(5, undefined)!,
      new AbortController().signal,
      undefined,
      report
    );
    source.destroy(failure);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(report.mock.calls).toEqual([[]]);
    await expect(stream.toArray()).rejects.toThrow(failure);
    expect(report).toHaveBeenCalledOnce();
  });
  it('rejects incorrect byte counts rather than concatenating changed data', async () => {
    const stream = await openRelayRange(
      { size: 10, open: async () => Readable.from([Buffer.alloc(9)]) },
      relayRange(10, undefined)!,
      new AbortController().signal
    );
    await expect(stream.toArray()).rejects.toThrow('Truncated media range');
  });
});
