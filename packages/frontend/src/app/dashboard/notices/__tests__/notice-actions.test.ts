import { afterEach, describe, expect, it, vi } from 'vitest';
import { changeNoticeStatus, type NoticeAction } from '../queries';
import type { AdminNotice } from '../model';

const displayed: AdminNotice = {
  id: 'test-notice',
  status: 'draft',
  title: 'Incorrect video',
  body: 'Use another source.',
  severity: 'warning',
  banner: false,
  target: { kind: 'series', provider: 'tmdb', id: '23', label: 'Test series' },
  startsAt: null,
  expiresAt: null,
  createdAt: 1766740000000,
  updatedAt: 1766740000000,
  publishedAt: null,
};

const actions: NoticeAction[] = ['publish', 'withdraw', 'delete'];
afterEach(() => vi.unstubAllGlobals());

describe('status transitions use the reviewed notice revision', () => {
  it.each(actions)('sends the reviewed revision for %s', async (action) => {
    const notice = { ...displayed };
    const fetchMock = vi.fn(async (_url: string, _options: RequestInit) =>
      Response.json({ success: true, data: {}, error: null })
    );
    vi.stubGlobal('fetch', fetchMock);

    await changeNoticeStatus(notice, action);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, request] = fetchMock.mock.calls[0];
    expect(url).toBe(
      '/api/v1/dashboard/notices/test-notice' +
        (action === 'delete' ? '' : '/' + action)
    );
    expect(request.method).toBe(action === 'delete' ? 'DELETE' : 'POST');
    expect(request.credentials).toBe('include');
    expect(JSON.parse(request.body as string)).toEqual({
      expectedUpdatedAt: notice.updatedAt,
    });
  });

  it.each(actions)(
    'rejects stale %s without sending a second request',
    async (action) => {
      // Another operator changes the targeted notice to a global banner after
      // the first operator has opened a confirmation dialog.
      const server = {
        ...displayed,
        target: null,
        banner: true,
        updatedAt: displayed.updatedAt + 1,
      };
      const fetchMock = vi.fn(async (_url: string, req: RequestInit) => {
        if (
          JSON.parse(req.body as string).expectedUpdatedAt !== server.updatedAt
        )
          return Response.json(
            {
              success: false,
              error: { code: 'CONFLICT', message: 'Notice changed' },
            },
            { status: 409 }
          );
        throw new Error('The stale action must not use a fresh revision');
      });
      vi.stubGlobal('fetch', fetchMock);

      await expect(changeNoticeStatus(displayed, action)).rejects.toMatchObject(
        {
          status: 409,
          code: 'CONFLICT',
        }
      );
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }
  );
});
