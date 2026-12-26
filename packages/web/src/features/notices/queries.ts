import React from 'react';
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { useKey } from '@/lib/jellyfin/queries';
import { useFeature } from '@/lib/jellyfin/server-info';
import { useSession } from '@/lib/jellyfin/session';
import {
  NOTICE_PAGE_SIZE,
  nextNoticeBoundary,
  nextNoticeOffset,
  type GlobalNoticePage,
  type NoticePage,
  type NoticeTitleIds,
  type ViewerNotice,
} from './model';

export { isNoticeActive } from './model';
export type { NoticeProvider, NoticeTitleIds, ViewerNotice } from './model';

const MINUTE = 60_000;
const PATH = '/Venaryo/Notices';
const common = {
  staleTime: 30_000,
  retry: false,
  networkMode: 'online',
  refetchOnReconnect: 'always',
  refetchOnWindowFocus: true,
  refetchIntervalInBackground: false,
} as const;

export function useGlobalNotices(offset = 0, enabled = true, poll = false) {
  const { client, user } = useSession();
  const supported = useFeature('notices');
  return useQuery({
    ...common,
    queryKey: [...useKey(), 'notices', 'global', offset],
    enabled: enabled && supported && !!user.Id && !!client.token,
    refetchInterval: enabled && poll ? MINUTE : false,
    queryFn: ({ signal }) =>
      client.request<GlobalNoticePage>('GET', PATH, {
        query: { offset, limit: NOTICE_PAGE_SIZE },
        connectivity: false,
        signal,
      }),
  });
}

export function useTitleNotices(ids: NoticeTitleIds | null, enabled = true) {
  const { client, user } = useSession();
  const supported = useFeature('notices');
  return useInfiniteQuery({
    ...common,
    queryKey: [...useKey(), 'notices', 'title', ids],
    enabled: enabled && supported && !!ids && !!user.Id && !!client.token,
    refetchInterval: enabled ? MINUTE : false,
    initialPageParam: 0,
    queryFn: ({ pageParam: offset, signal }) =>
      client.request<NoticePage>('GET', PATH + '/Title', {
        query: { ...ids, offset, limit: NOTICE_PAGE_SIZE },
        connectivity: false,
        signal,
      }),
    getNextPageParam: (last, _pages, offset) => nextNoticeOffset(last, offset),
  });
}

/** Reconcile with the server after errors too: a later edit can invalidate a read. */
export function useMarkNoticesRead() {
  const { client } = useSession();
  const cache = useQueryClient();
  const scope = useKey();
  return useMutation({
    retry: false,
    // Never queue a click to replay after a profile change or a long disconnection.
    networkMode: 'always',
    mutationFn: (notice: Pick<ViewerNotice, 'id' | 'revision'> | 'all') =>
      notice === 'all'
        ? client.request('POST', PATH + '/read-all', { connectivity: false })
        : client.request(
            'POST',
            PATH + '/' + encodeURIComponent(notice.id) + '/read',
            {
              body: { revision: notice.revision },
              connectivity: false,
            }
          ),
    onSettled: () =>
      cache.invalidateQueries({ queryKey: [...scope, 'notices'] }),
  });
}

/** Stop showing an expired notice on an open screen, including when offline. */
export function useNoticeClock(
  notices: readonly ViewerNotice[],
  enabled = true
): number {
  const [, tick] = React.useReducer((value: number) => value + 1, 0);
  const now = Date.now();
  const boundary = enabled ? nextNoticeBoundary(notices, now) : Infinity;
  React.useEffect(() => {
    if (!Number.isFinite(boundary)) return;
    const timer = window.setTimeout(
      tick,
      Math.max(0, Math.min(2_147_483_646, boundary - Date.now()))
    );
    return () => window.clearTimeout(timer);
  }, [boundary]);
  React.useEffect(() => {
    if (!enabled) return;
    const foreground = () => {
      if (!document.hidden) tick();
    };
    document.addEventListener('visibilitychange', foreground);
    return () => document.removeEventListener('visibilitychange', foreground);
  }, [enabled]);
  return now;
}
