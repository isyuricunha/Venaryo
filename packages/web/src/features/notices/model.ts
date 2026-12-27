export type NoticeProvider =
  | 'imdb'
  | 'tmdb'
  | 'tvdb'
  | 'kitsu'
  | 'anilist'
  | 'mal'
  | 'anidb'
  | 'simkl'
  | 'trakt';

export type NoticeTitleIds = {
  kind: 'movie' | 'series';
} & Partial<Record<NoticeProvider, string>>;

export interface ViewerNotice {
  id: string;
  revision: number;
  title: string;
  body: string;
  severity: 'info' | 'warning' | 'critical';
  banner: boolean;
  target: {
    kind: NoticeTitleIds['kind'];
    provider: NoticeProvider;
    id: string;
    label: string;
  } | null;
  startsAt: number | null;
  expiresAt: number | null;
  publishedAt: number;
  read: boolean;
}

export interface NoticePage {
  items: ViewerNotice[];
  total: number;
}

export interface GlobalNoticePage extends NoticePage {
  episodes?: {
    id: string;
    item: string;
    episode: string;
    title: string;
    body: string;
    expiresAt: number;
  }[];
  unreadCount: number;
  /** First known future unread-count transition, across every page. */
  countValidUntil: number | null;
  /** Independent of pagination: at most one highlighted unread global notice. */
  banner: ViewerNotice | null;
}

export const NOTICE_PAGE_SIZE = 20;

/** A stale total must not be guessed from only the visible page. */
export function globalUnreadCount(
  page: GlobalNoticePage | undefined,
  now: number
): number | null {
  if (!page) return null;
  const until = page.countValidUntil;
  return until === null || (Number.isFinite(until) && now < until)
    ? page.unreadCount + visibleEpisodes(page, now).length
    : null;
}

export function visibleEpisodes(
  page: GlobalNoticePage | undefined,
  now: number
) {
  return page?.episodes?.filter((alert) => alert.expiresAt > now) ?? [];
}

export type NoticeWindow = {
  startsAt?: number | null;
  expiresAt?: number | null;
};

export function isNoticeActive(
  notice: Pick<ViewerNotice, 'startsAt' | 'expiresAt'>,
  now: number
): boolean {
  return (
    (notice.startsAt == null || notice.startsAt <= now) &&
    (notice.expiresAt == null || now < notice.expiresAt)
  );
}

export function activeBanner(
  notice: ViewerNotice | null | undefined,
  now: number
): ViewerNotice | null {
  return notice?.banner &&
    notice.target === null &&
    !notice.read &&
    isNoticeActive(notice, now)
    ? notice
    : null;
}

/** Use server pagination even when a page contains duplicate or expired records. */
export function nextNoticeOffset(last: NoticePage, offset: number) {
  const next = offset + last.items.length;
  return next > offset && next < last.total ? next : undefined;
}

export function nextNoticeBoundary(
  notices: readonly NoticeWindow[],
  now: number
) {
  let at = Infinity;
  for (const { startsAt, expiresAt } of notices)
    for (const edge of [startsAt, expiresAt])
      if (edge != null && edge > now && edge < at) at = edge;
  return at;
}
