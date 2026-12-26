import React from 'react';
import { t } from '@lingui/core/macro';
import { Button } from '@aiostreams/ui/button';
import { cn } from '@aiostreams/ui/core/styling';
import {
  IoAlertCircleOutline,
  IoInformationCircleOutline,
  IoWarningOutline,
} from 'react-icons/io5';
import {
  isNoticeActive,
  useNoticeClock,
  useTitleNotices,
  type NoticeTitleIds,
  type ViewerNotice,
} from '@/features/notices/queries';
import { useFeature } from '@/lib/jellyfin/server-info';
import type { BaseItemDto } from '@/lib/jellyfin/types';
import { noticeTitleIds, noticesForTitle } from '@/lib/notice-title';
import { usePageShown } from '@/lib/page-shown';

function presentation(severity: ViewerNotice['severity']) {
  switch (severity) {
    case 'critical':
      return {
        label: t`Critical`,
        Icon: IoAlertCircleOutline,
        accent: 'text-red-700 dark:text-red-300',
      };
    case 'warning':
      return {
        label: t`Warning`,
        Icon: IoWarningOutline,
        accent: 'text-amber-800 dark:text-amber-300',
      };
    default:
      return {
        label: t`Information`,
        Icon: IoInformationCircleOutline,
        accent: 'text-blue-700 dark:text-blue-300',
      };
  }
}

function TitleNoticeList({ ids }: { ids: NoticeTitleIds }) {
  const query = useTitleNotices(ids);
  const titleId = React.useId();
  const matched = React.useMemo(
    () => noticesForTitle(ids, query.data?.pages ?? []),
    [ids, query.data]
  );
  const now = useNoticeClock(matched);
  const notices = matched.filter((notice) => isNoticeActive(notice, now));
  const failed = query.isError;

  if (!notices.length && !failed && !query.hasNextPage) return null;
  return (
    <section
      data-ui="item-notices"
      aria-labelledby={titleId}
      className="w-full min-w-0 max-w-3xl space-y-3 text-start"
    >
      <h2 id={titleId} className="text-xl font-semibold">
        {t`Notices for this title`}
      </h2>
      {!!notices.length && (
        <ul role="list" className="space-y-2">
          {notices.map((notice) => {
            const { label, Icon, accent } = presentation(notice.severity);
            return (
              <li
                key={notice.id}
                data-ui="item-notice"
                data-severity={notice.severity}
                className="flex min-w-0 items-start gap-3 rounded-xl border border-[--border] bg-[--paper] px-4 py-3 text-[--foreground]"
              >
                <Icon
                  aria-hidden="true"
                  className={cn('mt-0.5 size-5 shrink-0', accent)}
                />
                <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                  <span className={cn('text-xs font-semibold', accent)}>
                    {label}
                  </span>
                  <h3 dir="auto" className="font-semibold">
                    {notice.title}
                  </h3>
                  <p
                    dir="auto"
                    className="mt-1 whitespace-pre-wrap text-sm leading-relaxed"
                  >
                    {notice.body}
                  </p>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {failed && (
        <p role="status" className="text-sm">
          {t`We couldn't load the latest notices.`}
        </p>
      )}
      {(failed || query.hasNextPage) && (
        <Button
          type="button"
          intent="gray-outline"
          className="max-w-full min-h-11 whitespace-normal"
          disabled={query.isFetching}
          onClick={() => {
            if (failed && !query.isFetchNextPageError) void query.refetch();
            else void query.fetchNextPage();
          }}
        >
          {failed ? t`Try again` : t`Show more notices`}
        </Button>
      )}
    </section>
  );
}

/** A detail-page notice is advisory; it never opens a dialog or takes over Play. */
export function TitleNotices({
  item,
  requestedId,
}: {
  item: BaseItemDto;
  requestedId: string;
}) {
  const supported = useFeature('notices');
  const shown = usePageShown();
  const ids = React.useMemo(
    () => noticeTitleIds(requestedId, item),
    [requestedId, item]
  );
  return supported && shown && ids ? <TitleNoticeList ids={ids} /> : null;
}
