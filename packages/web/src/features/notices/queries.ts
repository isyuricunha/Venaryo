import React from 'react';
import {
  onlineManager,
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
  globalUnreadCount,
  nextNoticeBoundary,
  nextNoticeOffset,
  visibleEpisodes,
  type NoticeWindow,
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
  const scope = useKey();
  const cache = useQueryClient();
  const key = React.useMemo(
    () => [...scope, 'notices', 'global', offset],
    [scope, offset]
  );
  const active = enabled && supported && !!user.Id && !!client.token;
  const query = useQuery({
    ...common,
    queryKey: key,
    enabled: active,
    refetchInterval: enabled && poll ? MINUTE : false,
    queryFn: ({ signal }) =>
      client.request<GlobalNoticePage>('GET', PATH, {
        query: { offset, limit: NOTICE_PAGE_SIZE },
        connectivity: false,
        signal,
      }),
  });
  const deadline = query.data?.countValidUntil;
  // Episode expiry is known locally even if there is no global transition.
  // Do not invalidate the cache at episode boundaries: an offline viewer can
  // remove these entries and recalculate the count without a network request.
  const now = useNoticeClock(query.data?.episodes ?? [], active, deadline);
  const unreadCount = globalUnreadCount(query.data, now);
  const expired = deadline != null && now >= deadline;

  // One invalidation per locally observed transition. Multiple observers of
  // the same page share a query; inactive pages will refetch on their next use.
  // A failed request (or a response with the same expired boundary) must not
  // create a retry loop. The regular poll and reconnect/focus can recover it.
  React.useEffect(() => {
    if (!active || !expired || cache.getQueryState(key)?.isInvalidated) return;
    void cache.invalidateQueries(
      {
        queryKey: key,
        exact: true,
        refetchType:
          onlineManager.isOnline() && !document.hidden ? 'active' : 'none',
      },
      { cancelRefetch: false }
    );
  }, [active, expired, deadline, cache, key]);

  return { ...query, unreadCount, episodes: visibleEpisodes(query.data, now) };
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
  notices: readonly NoticeWindow[],
  enabled = true,
  countValidUntil?: number | null
): number {
  const [, tick] = React.useReducer((value: number) => value + 1, 0);
  const now = Date.now();
  let boundary = enabled ? nextNoticeBoundary(notices, now) : Infinity;
  if (enabled && countValidUntil != null && countValidUntil > now)
    boundary = Math.min(boundary, countValidUntil);
  React.useEffect(() => {
    if (!Number.isFinite(boundary)) return;
    let timer: number;
    const schedule = () => {
      const remaining = boundary - Date.now();
      if (remaining <= 0) return tick();
      timer = window.setTimeout(schedule, Math.min(2_147_483_646, remaining));
    };
    schedule();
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
