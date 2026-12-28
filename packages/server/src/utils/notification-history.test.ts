import { beforeEach, expect, it, vi } from 'vitest';
const observer = vi.hoisted(() => ({
  record: vi.fn(async (_: unknown) => 'fixture-id'),
  finish: vi.fn(async () => {}),
  next: vi.fn(async () => {}),
}));
vi.mock('@aiostreams/core', () => ({
  NotificationHistoryRepository: observer,
}));
import { sendObservedDigest } from './notification-history.js';
const url =
  'https://discord.com/api/webhooks/123456789012345678/' + 'x'.repeat(60);
beforeEach(() => vi.clearAllMocks());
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
    await sendObservedDigest(url, ['Private title'], {
      kind: 'catalog',
      fetcher: send,
    });
    expect(send).toHaveBeenCalledTimes(1);
    expect(observer.record).toHaveBeenCalledWith({
      kind: 'catalog',
      channel: 'webhook',
      state: 'attempted',
      count: 1,
      attempt: undefined,
    });
    expect(observer.finish).toHaveBeenCalledWith('fixture-id', {
      state,
      httpStatus: status,
    });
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
  expect(observer.finish).toHaveBeenCalledWith('fixture-id', {
    state: 'ambiguous',
    httpStatus: undefined,
    retryAfterMs: undefined,
  });
  expect(observer.next).toHaveBeenCalledWith(
    'fixture-id',
    'next_check',
    undefined
  );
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
  expect(observer.record).toHaveBeenCalledWith(
    expect.objectContaining({ kind: 'episode', attempt: 4 })
  );
  expect(observer.finish).toHaveBeenCalledWith('fixture-id', {
    state: 'rate_limited',
    httpStatus: 429,
    retryAfterMs: 2000,
  });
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
  expect(observer.finish).toHaveBeenCalledWith('fixture-id', {
    state: 'ambiguous',
    httpStatus: 200,
    retryAfterMs: undefined,
  });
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
