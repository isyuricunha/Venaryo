import { useInfiniteQuery, useQueries, useQuery } from '@tanstack/react-query';
import { useSession } from './session';
import { useFeature, useServerInfo } from './server-info';
import {
  canSendToDevice,
  scopedSessions,
  deviceListPolicy,
} from '@/lib/remote/devices';
import { ticksToMs } from '@/lib/format';
import type {
  BaseItemDto,
  BaseItemDtoQueryResult,
  HistoryEntry,
  HistoryPage,
  PickableUser,
  SessionInfoDto,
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

export function useDeviceListPolicy(purpose: 'activity' | 'remote') {
  const { stock, features } = useServerInfo();
  return deviceListPolicy(
    {
      stock,
      scoped: !!features.scopedDeviceSessions,
      native: !!features.viewerSessions,
    },
    purpose
  );
}

export function useOwnSessions(enabled: boolean) {
  const { client, user } = useSession();
  const { connectedOnly, ownUserOnly, playbackDetails } =
    useDeviceListPolicy('activity');
  return useQuery({
    queryKey: [
      ...useKey(),
      OWN_SESSIONS,
      client.deviceId,
      connectedOnly,
      ownUserOnly,
      playbackDetails,
    ],
    queryFn: async ({ signal }) =>
      scopedSessions(
        await client.get<SessionInfoDto[]>(
          '/Sessions',
          connectedOnly
            ? {
                ControllableByUserId: user.Id,
              }
            : {
                ActiveWithinSeconds: 960,
              },
          signal
        ),
        ownUserOnly,
        user.Id,
        playbackDetails
      ),
    refetchInterval: 15_000,
    enabled,
    retry: false,
  });
}

export function useRemoteDevices(
  opts: { pollMs?: number; enabled?: boolean } = {}
) {
  const { client, user } = useSession();
  const { ownUserOnly, playbackDetails } = useDeviceListPolicy('remote');
  return useQuery({
    queryKey: [
      ...useKey(),
      REMOTE_DEVICES,
      client.deviceId,
      ownUserOnly,
      playbackDetails,
    ],
    queryFn: async ({ signal }) => {
      const sessions = await client.get<SessionInfoDto[]>(
        '/Sessions',
        {
          ControllableByUserId: user.Id,
        },
        signal
      );
      return scopedSessions(
        sessions,
        ownUserOnly,
        user.Id,
        playbackDetails
      ).filter((session) => canSendToDevice(session, client.deviceId));
    },
    staleTime: opts.pollMs ? 0 : 30_000,
    refetchInterval: opts.pollMs ?? false,
    enabled: opts.enabled ?? true,
    retry: false,
  });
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
