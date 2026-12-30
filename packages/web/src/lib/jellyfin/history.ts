import {
  useInfiniteQuery,
  useQueries,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { useSession } from './session';
import { useFeature } from './server-info';
import {
  canSendToDevice,
  beginDeviceProof,
  currentDeviceSnapshot,
  deviceSessionScope,
  deviceSnapshotSharing,
  loadDeviceSnapshot,
  SAFE_EMPTY_DEVICE_SNAPSHOT,
  type DeviceSnapshot,
} from '@/lib/remote/devices';
import { JellyfinError } from './client';
import { ticksToMs } from '@/lib/format';
import type {
  BaseItemDto,
  BaseItemDtoQueryResult,
  HistoryEntry,
  HistoryPage,
  PickableUser,
  WebActivity,
} from './types';
import { PAGE, useKey } from './queries';

/** The users this session can switch to, whatever history it may read. */
export function usePickableUsers() {
  const { client } = useSession();
  return useQuery({
    queryKey: [...useKey(), 'pickable-users'],
    meta: { cache: 'account' },
    queryFn: () => client.get<PickableUser[]>('/AIOStreams/Users'),
    enabled: useFeature('users'),
    staleTime: 5 * 60_000,
  });
}

export function useOwnAvatar(): string | null {
  const { user } = useSession();
  const users = usePickableUsers();
  return users.data?.find((u) => u.user.Id === user.Id)?.avatar ?? null;
}

export function useActivity(enabled = true) {
  const { client } = useSession();
  return useQuery({
    queryKey: [...useKey(), 'activity'],
    queryFn: () => client.get<WebActivity>('/AIOStreams/Activity'),
    refetchInterval: 15_000,
    enabled,
  });
}

export function useHistory(
  userId: string | null,
  localOnly: boolean,
  enabled = true
) {
  const { client } = useSession();
  return useInfiniteQuery({
    queryKey: [...useKey(), 'history', userId, localOnly],
    meta: { cache: 'history' },
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      client.get<HistoryPage>('/AIOStreams/History', {
        userId,
        source: localOnly ? 'local' : undefined,
        cursor: pageParam,
      }),
    getNextPageParam: (last) => last.cursor ?? undefined,
    enabled,
  });
}

function useDeviceSnapshot(
  purpose: 'activity' | 'remote',
  opts: { pollMs?: number; enabled?: boolean }
) {
  const { client, user } = useSession();
  const queryClient = useQueryClient();
  const preferProof = useFeature('scopedDeviceSessions');
  const remote = purpose === 'remote';
  const scope = deviceSessionScope(client.base, user.Id, client.deviceId);
  const query = useQuery({
    queryKey: [
      ...useKey(),
      remote ? REMOTE_DEVICES : OWN_SESSIONS,
      client.deviceId,
      'response-proof-v2',
      preferProof,
    ],
    queryFn: async ({ signal, queryKey }) => {
      const connected = { ControllableByUserId: user.Id };
      const flight = beginDeviceProof(queryClient, scope);
      const snapshot = await loadDeviceSnapshot({
        preferProof,
        scoped: () =>
          client.get<unknown>(
            '/Venaryo/DeviceSessions',
            remote ? connected : { ActiveWithinSeconds: 960 },
            signal
          ),
        legacy: () => client.get<unknown>('/Sessions', connected, signal),
        unavailable: (error) =>
          error instanceof SyntaxError ||
          (error instanceof JellyfinError &&
            (error.status === 404 || error.status === 405)),
        clear: () => {
          if (signal.aborted) return;
          flight.revoke();
          queryClient.setQueriesData<DeviceSnapshot>(
            {
              predicate: (q) =>
                q.queryKey[0] === queryKey[0] &&
                q.queryKey[1] === queryKey[1] &&
                q.queryKey[2] === queryKey[2] &&
                (q.queryKey[3] === REMOTE_DEVICES ||
                  q.queryKey[3] === OWN_SESSIONS) &&
                q.queryKey[4] === queryKey[4] &&
                q.queryKey[5] === 'response-proof-v2',
            },
            (old) => (old?.playbackDetails ? SAFE_EMPTY_DEVICE_SNAPSHOT : old)
          );
        },
        userId: user.Id,
      });
      // A simultaneous poll may already have revoked proof in this scope.
      // Never place a delayed, previously verified response into the cache.
      if (snapshot.playbackDetails && !flight.current())
        return SAFE_EMPTY_DEVICE_SNAPSHOT;
      const stamped: DeviceSnapshot = snapshot.playbackDetails
        ? { ...snapshot, proofGeneration: flight.generation }
        : snapshot;
      return remote
        ? {
            ...stamped,
            sessions: stamped.sessions.filter((session) =>
              canSendToDevice(session, client.deviceId)
            ),
          }
        : stamped;
    },
    structuralSharing: deviceSnapshotSharing(queryClient, scope),
    staleTime: remote && !opts.pollMs ? 30_000 : 0,
    refetchInterval: opts.pollMs ?? false,
    enabled: (opts.enabled ?? true) && !!user.Id,
    retry: false,
  });
  if (query.data === undefined) return query;
  const data = currentDeviceSnapshot(queryClient, scope, query.data);
  return data && data !== query.data ? { ...query, data } : query;
}

export function useOwnSessions(enabled: boolean) {
  return useDeviceSnapshot('activity', { enabled, pollMs: 15_000 });
}

export function useRemoteDevices(
  opts: { pollMs?: number; enabled?: boolean } = {}
) {
  return useDeviceSnapshot('remote', opts);
}

export const OWN_SESSIONS = 'own-sessions';

export const REMOTE_DEVICES = 'remote-devices';

function playedEntry(userId: string, item: BaseItemDto): HistoryEntry {
  const at = Date.parse(item.UserData?.LastPlayedDate ?? '') || 0;
  return {
    userId,
    itemKey: item.Id!,
    kind: item.Type === 'Episode' ? 'episode' : 'movie',
    played: !!item.UserData?.Played,
    playCount: Math.max(1, item.UserData?.PlayCount ?? 0),
    positionMs: 0,
    durationMs: ticksToMs(item.RunTimeTicks),
    favorite: !!item.UserData?.IsFavorite,
    lastPlayedAt: at || null,
    sortAt: at,
    origin: null,
    tracker: null,
    item,
  };
}

export function useOwnHistory(enabled: boolean) {
  const { client, user } = useSession();
  return useInfiniteQuery({
    queryKey: [...useKey(), 'own-history'],
    meta: { cache: 'history' },
    initialPageParam: 0,
    queryFn: async ({ pageParam }): Promise<HistoryPage> => {
      const res = await client.get<BaseItemDtoQueryResult>('/Items', {
        userId: user.Id,
        Filters: 'IsPlayed',
        SortBy: 'DatePlayed',
        SortOrder: 'Descending',
        Recursive: true,
        IncludeItemTypes: 'Movie,Episode',
        StartIndex: pageParam,
        Limit: PAGE,
        EnableTotalRecordCount: true,
      });
      const items = res.Items ?? [];
      const end = pageParam + items.length;
      return {
        items: items.map((item) => playedEntry(user.Id!, item)),
        cursor:
          items.length && end < (res.TotalRecordCount ?? 0)
            ? String(end)
            : null,
      };
    },
    getNextPageParam: (last) => (last.cursor ? Number(last.cursor) : undefined),
    enabled,
  });
}

const OWN_TOTALS = [
  [
    '/Items',
    { Filters: 'IsPlayed', IncludeItemTypes: 'Movie', Recursive: true },
  ],
  [
    '/Items',
    { Filters: 'IsPlayed', IncludeItemTypes: 'Episode', Recursive: true },
  ],
  ['/UserItems/Resume', { MediaTypes: 'Video' }],
  [
    '/Items',
    {
      Filters: 'IsFavorite',
      IncludeItemTypes: 'Movie,Series',
      Recursive: true,
    },
  ],
] as const;

export function useOwnTotals(enabled: boolean) {
  const { client, user } = useSession();
  const key = useKey();
  const results = useQueries({
    queries: OWN_TOTALS.map(([path, filter], i) => ({
      queryKey: [...key, 'own-total', i],
      meta: { cache: 'history' },
      queryFn: async () =>
        (
          await client.get<BaseItemDtoQueryResult>(path, {
            userId: user.Id,
            Limit: 0,
            EnableTotalRecordCount: true,
            ...filter,
          })
        ).TotalRecordCount ?? 0,
      enabled,
    })),
  });
  const [movies, episodes, inProgress, favorites] = results.map((r) => r.data);
  return { movies, episodes, inProgress, favorites };
}
