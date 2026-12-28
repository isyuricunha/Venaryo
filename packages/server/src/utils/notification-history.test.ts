import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const observer = vi.hoisted(() => ({
  record: vi.fn(async (_: unknown, _at: number, id: string) => id),
  finish: vi.fn(async (_id: string, _outcome: unknown, _at: number) => {}),
  next: vi.fn(async (_id: string, _action: string, _due?: number) => {}),
}));
vi.mock('@aiostreams/core', () => ({
  NotificationHistoryRepository: observer,
}));
import {
  notificationHistoryObserverStatus,
  recordNotification,
  sendObservedDigest,
} from './notification-history.js';
const url =
  'https://discord.com/api/webhooks/123456789012345678/' + 'x'.repeat(60);
const idle = () =>
  vi.waitFor(
    () => expect(notificationHistoryObserverStatus().pending).toBe(0),
    { timeout: 10000 }
  );
const recorded = () => observer.record.mock.calls[0][2];
beforeEach(() => vi.clearAllMocks());
afterEach(idle);
it.each([
  [200, { id: 'receipt' }, 'confirmed'],
  [200, { id: 123 }, 'accepted'],
  [200, {}, 'accepted'],
  [204, null, 'accepted'],
] as const)(
  'records only real receipt evidence for HTTP %i',
  async (status, body, state) => {
    const send = vi.fn<typeof fetch>(async () =>
      body === null
        ? new Response(null, { status })
        : Response.json(body, { status })
    );
    const result = await sendObservedDigest(url, ['Private title'], {
      kind: 'catalog',
      fetcher: send,
    });
    if (status === 204) expect(result).toEqual({ confirmed: false, embeds: 0 });
    expect(send).toHaveBeenCalledTimes(1);
    await idle();
    expect(observer.record).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'catalog',
        channel: 'webhook',
        state: 'attempted',
        count: 1,
        attempt: undefined,
      }),
      expect.any(Number),
      expect.any(String)
    );
    expect(observer.finish).toHaveBeenCalledWith(
      recorded(),
      expect.objectContaining({ state, httpStatus: status }),
      expect.any(Number)
    );
    expect(observer.record.mock.invocationCallOrder[0]).toBeLessThan(
      observer.finish.mock.invocationCallOrder[0]
    );
    expect(JSON.stringify(observer.record.mock.calls)).not.toContain(
      'Private title'
    );
    expect(JSON.stringify(observer.record.mock.calls)).not.toContain(url);
    expect(observer.next).not.toHaveBeenCalled();
  }
);
it('distinguishes ambiguous loss of receipt from 429 and does not add a retry', async () => {
  const network = vi.fn<typeof fetch>(async () => {
    throw Error('fixture provider private body');
  });
  await expect(
    sendObservedDigest(url, ['test'], { kind: 'catalog', fetcher: network })
  ).rejects.toThrow();
  await idle();
  const id = recorded();
  expect(observer.finish).toHaveBeenCalledWith(
    id,
    { state: 'ambiguous', httpStatus: undefined, retryAfterMs: undefined },
    expect.any(Number)
  );
  expect(observer.next).toHaveBeenCalledWith(id, 'next_check', undefined);
  expect(network).toHaveBeenCalledTimes(1);
  vi.clearAllMocks();
  const limited = vi.fn<typeof fetch>(async () =>
    Response.json({ retry_after: 2 }, { status: 429 })
  );
  await expect(
    sendObservedDigest(url, ['test'], {
      kind: 'episode',
      attempt: 4,
      fetcher: limited,
    })
  ).rejects.toMatchObject({ status: 429 });
  await idle();
  expect(observer.record).toHaveBeenCalledWith(
    expect.objectContaining({ kind: 'episode', attempt: 4 }),
    expect.any(Number),
    expect.any(String)
  );
  expect(observer.finish).toHaveBeenCalledWith(
    recorded(),
    { state: 'rate_limited', httpStatus: 429, retryAfterMs: 2000 },
    expect.any(Number)
  );
  expect(observer.next).not.toHaveBeenCalled(); // worker owns retries
  expect(limited).toHaveBeenCalledTimes(1);
});
it('marks accepted status with malformed receipt as ambiguous and leaves manual recap untouched', async () => {
  const send = vi.fn<typeof fetch>(
    async () => new Response('{', { status: 200 })
  );
  await expect(
    sendObservedDigest(url, ['test'], {
      kind: 'catalog',
      recap: true,
      fetcher: send,
    })
  ).rejects.toThrow();
  await idle();
  expect(observer.finish).toHaveBeenCalledWith(
    recorded(),
    { state: 'ambiguous', httpStatus: 200, retryAfterMs: undefined },
    expect.any(Number)
  );
  expect(observer.next).not.toHaveBeenCalled();
  expect(send).toHaveBeenCalledTimes(1);
});
it('fails open for history write errors without weakening destination validation', async () => {
  observer.record.mockRejectedValueOnce(Error('history db unavailable'));
  const send = vi.fn<typeof fetch>(async () =>
    Response.json({ id: 'receipt' })
  );
  expect(
    await sendObservedDigest(url, ['test'], { kind: 'catalog', fetcher: send })
  ).toMatchObject({ confirmed: true });
  expect(send).toHaveBeenCalledTimes(1);
  await expect(
    sendObservedDigest('http://example.invalid', ['test'], {
      kind: 'catalog',
      fetcher: send,
    })
  ).rejects.toThrow('Invalid Discord webhook');
  expect(send).toHaveBeenCalledTimes(1);
});
// A short test deadline proves completion without releasing the observer. A
// promise that waited on the held write would fail instead of hanging the run.
async function bounded<T>(task: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      task,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('delivery waited for history')),
          1000
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
it('delivers and preserves 429 while an INSERT is held, then bounds observer backlog and keeps operation order', async () => {
  const gate = Promise.withResolvers<void>();
  observer.record.mockImplementationOnce(async (_event, _at, id) => {
    await gate.promise;
    return id;
  });
  const ok = vi.fn<typeof fetch>(async () => Response.json({ id: 'receipt' }));
  const limited = vi.fn<typeof fetch>(async () =>
    Response.json({ retry_after: 3 }, { status: 429 })
  );
  try {
    expect(
      await bounded(
        sendObservedDigest(url, ['test'], { kind: 'catalog', fetcher: ok })
      )
    ).toMatchObject({ confirmed: true });
    await vi.waitFor(() => expect(observer.record).toHaveBeenCalledTimes(1));
    await expect(
      bounded(
        sendObservedDigest(url, ['test'], { kind: 'episode', fetcher: limited })
      )
    ).rejects.toMatchObject({ status: 429, retryAfterMs: 3000 });
    expect(ok).toHaveBeenCalledTimes(1);
    expect(limited).toHaveBeenCalledTimes(1);
    expect(observer.finish).not.toHaveBeenCalled();
    const before = notificationHistoryObserverStatus();
    let omitted = 0;
    for (let i = 0; i < before.capacity * 2; i++)
      if (
        !recordNotification({
          kind: 'notice',
          channel: 'inbox',
          state: 'read',
          count: 1,
        })
      )
        omitted++;
    const saturated = notificationHistoryObserverStatus();
    expect(saturated.pending).toBe(saturated.capacity);
    expect(saturated.dropped - before.dropped).toBe(omitted);
    expect(omitted).toBeGreaterThan(0);
  } finally {
    gate.resolve();
  }
  await idle();
  const first = observer.record.mock.calls[0][2],
    second = observer.record.mock.calls[1][2];
  expect(observer.finish).toHaveBeenCalledWith(
    first,
    expect.objectContaining({ state: 'confirmed' }),
    expect.any(Number)
  );
  expect(observer.finish).toHaveBeenCalledWith(
    second,
    expect.objectContaining({ state: 'rate_limited' }),
    expect.any(Number)
  );
  expect(observer.record.mock.invocationCallOrder[0]).toBeLessThan(
    observer.finish.mock.invocationCallOrder[0]
  );
  expect(observer.finish.mock.invocationCallOrder[0]).toBeLessThan(
    observer.record.mock.invocationCallOrder[1]
  );
}, 15000);
it('does not wait for a held UPDATE after a valid receipt or HTTP-only acceptance', async () => {
  const gate = Promise.withResolvers<void>();
  observer.finish.mockImplementationOnce(async () => {
    await gate.promise;
  });
  try {
    expect(
      await bounded(
        sendObservedDigest(url, ['test'], {
          kind: 'catalog',
          fetcher: async () => Response.json({ id: 'receipt' }),
        })
      )
    ).toMatchObject({ confirmed: true });
    await vi.waitFor(() => expect(observer.finish).toHaveBeenCalledTimes(1));
    expect(
      await bounded(
        sendObservedDigest(url, ['test'], {
          kind: 'catalog',
          fetcher: async () => new Response(null, { status: 204 }),
        })
      )
    ).toEqual({ confirmed: false, embeds: 0 });
  } finally {
    gate.resolve();
  }
  await idle();
  expect(observer.finish).toHaveBeenCalledTimes(2);
});
