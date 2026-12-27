import { EpisodeInbox } from '@/features/discovery/interests';
import React from 'react';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useLingui } from '@lingui/react';
import {
  BiBell,
  BiCheck,
  BiInfoCircle,
  BiError,
  BiErrorCircle,
} from 'react-icons/bi';
import { cn } from '@aiostreams/ui/core/styling';
import type { SidebarItem } from '@aiostreams/ui/shared/sidebar';
import { PageBody, PageHeader } from '@/components/shell/page';
import { useReachable } from '@/lib/jellyfin/connection';
import { useFeature } from '@/lib/jellyfin/server-info';
import { navigate, to } from '@/lib/paths';
import { DeviceNotices } from './device';
import { useSearchParam } from '@/hooks/use-search-param';
import { usePageShown } from '@/lib/page-shown';
import { activeBanner, isNoticeActive, NOTICE_PAGE_SIZE } from './model';
import {
  useGlobalNotices,
  useMarkNoticesRead,
  useNoticeClock,
  type ViewerNotice,
} from './queries';

const control =
  'inline-flex min-h-11 items-center justify-center gap-2 rounded-full px-4 text-sm font-semibold text-white ring-inset hover:bg-white/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white disabled:opacity-50';

export function useNoticesNav(
  pathname: string,
  active: boolean
): SidebarItem | null {
  const available = useFeature('notices');
  const { unreadCount: count } = useGlobalNotices(0, active, true);
  const name = count ? t`Notices (${count})` : t`Notices`;
  const Icon = React.useMemo(
    () =>
      function NoticeIcon({ className }: { className?: string }) {
        return (
          <span
            aria-hidden="true"
            className={cn('relative inline-flex shrink-0', className)}
          >
            <BiBell />
            {!!count && (
              <span className="absolute -end-0.5 -top-0.5 size-2 rounded-full bg-amber-300 ring-1 ring-black" />
            )}
          </span>
        );
      },
    [count]
  );
  return available
    ? {
        id: 'notices',
        name,
        iconType: Icon,
        isCurrent: pathname === to.notices,
        onClick: () => navigate(to.notices),
      }
    : null;
}

function markLabel(title: string) {
  return t`Mark as read: ${title}`;
}

function markError() {
  return t`Could not save your read status. Try again.`;
}

function Severity({ severity }: { severity: ViewerNotice['severity'] }) {
  const [Icon, label, colour] =
    severity === 'critical'
      ? ([BiErrorCircle, t`Important`, 'text-rose-300'] as const)
      : severity === 'warning'
        ? ([BiError, t`Warning`, 'text-amber-300'] as const)
        : ([BiInfoCircle, t`Information`, 'text-sky-300'] as const);
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 text-xs font-semibold',
        colour
      )}
    >
      <Icon aria-hidden="true" className="text-base" />
      {label}
    </span>
  );
}

/** In Home's normal document flow, never over the video or its controls. */
export function NoticeBanner() {
  const shown = usePageShown();
  const available = useFeature('notices');
  const { data } = useGlobalNotices(0, shown);
  const now = useNoticeClock(data?.banner ? [data.banner] : [], shown);
  const notice = activeBanner(data?.banner, now);
  if (!shown || !available || !notice) return null;
  return (
    <aside
      data-ui="notice-banner"
      aria-label={t`Highlighted notice`}
      className="relative flex w-full min-w-0 flex-wrap items-center gap-x-6 gap-y-3 rounded-2xl border border-white/15 bg-[--background] p-4 sm:p-5"
    >
      <div className="min-w-0 flex-1 basis-48">
        <Severity severity={notice.severity} />
        <h2 className="mt-1 break-words text-base font-bold [overflow-wrap:anywhere] sm:text-lg">
          {notice.title}
        </h2>
        <p className="mt-1 line-clamp-2 whitespace-pre-line break-words text-sm leading-relaxed text-gray-300 [overflow-wrap:anywhere]">
          {notice.body}
        </p>
      </div>
      <button
        type="button"
        className={cn(control, 'border border-white/20')}
        onClick={() => navigate(to.notices)}
      >
        <BiBell aria-hidden="true" />
        <Trans>Open notices</Trans>
      </button>
    </aside>
  );
}

export function NoticesPage() {
  const available = useFeature('notices');
  const shown = usePageShown();
  const online = useReachable();
  const [selected] = useSearchParam('notice');
  const [offset, setOffset] = React.useState(0);
  const list = useGlobalNotices(offset, shown, offset !== 0);
  const write = useMarkNoticesRead();
  const now = useNoticeClock(list.data?.items ?? [], shown);
  const notices =
    list.data?.items.filter(
      (n) => n.target === null && isNoticeActive(n, now)
    ) ?? [];
  const total = list.data?.total;
  const focused = React.useRef<string | undefined>(undefined);
  React.useEffect(() => {
    if (
      !shown ||
      !selected ||
      focused.current === selected ||
      !list.data ||
      list.isFetching
    )
      return;
    const entry = Array.from(
      document.querySelectorAll<HTMLElement>('[data-notice-id]')
    ).find((el) => el.dataset.noticeId === selected);
    if (entry) {
      entry.focus({ preventScroll: true });
      entry.scrollIntoView({ block: 'center' });
      focused.current = selected;
    } else if (offset + NOTICE_PAGE_SIZE < list.data.total) {
      setOffset(offset + NOTICE_PAGE_SIZE);
    } else {
      focused.current = selected;
      setOffset(0);
    }
  }, [selected, shown, list.data, list.isFetching, offset]);
  const unread = list.unreadCount;
  const { i18n } = useLingui();
  const date = React.useMemo(
    () =>
      new Intl.DateTimeFormat(i18n.locale, {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
      }),
    [i18n.locale]
  );
  React.useEffect(() => {
    if (total !== undefined && offset > 0 && offset >= total)
      setOffset(
        Math.max(
          0,
          Math.floor((total - 1) / NOTICE_PAGE_SIZE) * NOTICE_PAGE_SIZE
        )
      );
  }, [total, offset]);

  return (
    <PageBody>
      <PageHeader
        title={<Trans>Notices</Trans>}
        beside={
          available && unread !== null && unread > 0 ? (
            <span
              data-ui="notice-unread-count"
              className="text-sm font-medium text-amber-300"
            >{t`Unread: ${unread}`}</span>
          ) : undefined
        }
        actions={
          available && unread !== null && unread > 0 ? (
            <button
              type="button"
              className={cn(control, 'border border-white/15')}
              disabled={!online || write.isPending}
              data-action="mark-all-notices-read"
              onClick={() => write.mutate('all')}
            >
              <BiCheck aria-hidden="true" />
              <Trans>Mark all as read</Trans>
            </button>
          ) : undefined
        }
      />
      <DeviceNotices />
      <EpisodeInbox episodes={list.data?.episodes} />
      <section
        data-ui="notice-inbox"
        aria-label={t`Server notices`}
        className="w-full min-w-0 max-w-3xl space-y-4"
      >
        {!available ? (
          <p className="text-gray-300">
            <Trans>This server does not offer notices.</Trans>
          </p>
        ) : (
          <>
            <div role="status" aria-live="polite" className="empty:hidden">
              {!online ? (
                <p className="text-gray-300">
                  <Trans>
                    You're offline. Notices will refresh when you reconnect.
                  </Trans>
                </p>
              ) : list.isError ? (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <p>
                    <Trans>Could not refresh notices.</Trans>
                  </p>
                  <button
                    type="button"
                    className={cn(control, 'underline')}
                    disabled={list.isFetching}
                    onClick={() => void list.refetch()}
                  >
                    <Trans>Try again</Trans>
                  </button>
                </div>
              ) : list.isPending ? (
                <p>
                  <Trans>Loading notices…</Trans>
                </p>
              ) : !notices.length && !list.data?.episodes?.length ? (
                <p className="text-gray-300">
                  <Trans>No notices to show.</Trans>
                </p>
              ) : null}
            </div>
            {write.isError && (
              <p role="status" className="text-sm text-amber-300">
                {markError()}
              </p>
            )}
            {!!notices.length && (
              <ul className="space-y-3">
                {notices.map((n) => (
                  <li
                    key={n.id}
                    data-notice-id={n.id}
                    tabIndex={-1}
                    className="min-w-0 rounded-2xl border border-white/15 bg-white/[0.04] p-4 sm:p-5"
                  >
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <Severity severity={n.severity} />
                      {!n.read && (
                        <span className="rounded-full bg-amber-300/15 px-2 py-0.5 text-xs font-semibold text-amber-200">
                          <Trans>Unread</Trans>
                        </span>
                      )}
                      <time
                        dateTime={new Date(n.publishedAt).toISOString()}
                        className="text-xs text-gray-400"
                      >
                        {date.format(n.publishedAt)}
                      </time>
                    </div>
                    <h2 className="mt-2 break-words text-lg font-bold [overflow-wrap:anywhere]">
                      {n.title}
                    </h2>
                    <p className="mt-1 whitespace-pre-line break-words text-sm leading-relaxed text-gray-200 [overflow-wrap:anywhere]">
                      {n.body}
                    </p>
                    {!n.read && (
                      <button
                        type="button"
                        className={cn(control, 'mt-2 border border-white/15')}
                        data-action="mark-notice-read"
                        aria-label={markLabel(n.title)}
                        disabled={!online || write.isPending}
                        onClick={() => write.mutate(n)}
                      >
                        <BiCheck aria-hidden="true" />
                        <Trans>Mark as read</Trans>
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {(offset > 0 ||
              (total !== undefined && total > offset + NOTICE_PAGE_SIZE)) && (
              <nav
                aria-label={t`Notice pages`}
                className="flex flex-wrap items-center gap-3"
              >
                <button
                  type="button"
                  className={cn(control, 'border border-white/15')}
                  disabled={offset === 0 || list.isFetching}
                  onClick={() =>
                    setOffset(Math.max(0, offset - NOTICE_PAGE_SIZE))
                  }
                >
                  <Trans>Previous</Trans>
                </button>
                <button
                  type="button"
                  className={cn(control, 'border border-white/15')}
                  disabled={
                    !total ||
                    offset + NOTICE_PAGE_SIZE >= total ||
                    list.isFetching
                  }
                  onClick={() => setOffset(offset + NOTICE_PAGE_SIZE)}
                >
                  <Trans>Next</Trans>
                </button>
              </nav>
            )}
          </>
        )}
      </section>
    </PageBody>
  );
}
