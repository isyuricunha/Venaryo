import React from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { BiBell, BiHistory, BiPlus } from 'react-icons/bi';
import { Button } from '@aiostreams/ui/button';
import { Card } from '@aiostreams/ui/card';
import {
  ConfirmationDialog,
  useConfirmationDialog,
} from '@aiostreams/ui/shared/confirmation-dialog';
import { toast } from 'sonner';
import { DashboardPage } from '@/app/dashboard/dashboard-page';
import { DashboardQueryBoundary } from '@/components/shared/dashboard-query-boundary';
import { APIError } from '@/lib/api';
import { Editor } from './editor';
import { NotificationHistory, useHistoryLabels } from './notification-history';
import {
  kindLabel,
  PROVIDERS,
  SEVERITY_LABELS,
  visibility,
  type AdminNotice,
} from './model';
import {
  changeNoticeStatus,
  noticesKey,
  PAGE_SIZE,
  useNotices,
  type NoticeAction,
} from './queries';

const actionLabels = {
  publish: 'Publish',
  withdraw: 'Withdraw',
  delete: 'Delete',
};
const date = (ms: number) =>
  new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(ms);
const statusStyle = {
  Live: 'border-green-500/35 text-[--green]',
  Scheduled: 'border-sky-500/35 text-[--blue]',
  Draft: 'border-[--border] text-[--muted-highlight]',
  Withdrawn: 'border-[--border] text-[--muted-highlight]',
  Expired: 'border-[--border] text-[--muted-highlight]',
};
function Placement({ item }: { item: AdminNotice }) {
  return item.target ? (
    <>
      {item.target.label}{' '}
      <span className="text-[--muted-highlight]">
        · {kindLabel(item.target.kind)} · {PROVIDERS[item.target.provider]}{' '}
        {item.target.id}
      </span>
    </>
  ) : (
    <>
      Everyone · Inbox{item.banner && ' · Banner'}
      {item.notifyDevice && ' · Device notifications'}
    </>
  );
}

export function NoticesPage() {
  const cache = useQueryClient();
  const tr = useHistoryLabels();
  const [history, setHistory] = React.useState(false);
  // undefined is the list; null creates a new draft.
  const [editing, setEditing] = React.useState<AdminNotice | null | undefined>(
    undefined
  );
  const [offset, setOffset] = React.useState(0);
  const [intent, setIntent] = React.useState<{
    action: NoticeAction;
    item: AdminNotice;
  } | null>(null);
  const [error, setError] = React.useState('');
  const [now, setNow] = React.useState(Date.now);
  React.useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(timer);
  }, []);
  const list = useNotices(offset);
  React.useEffect(() => {
    if (list.data && list.data.total <= offset && offset > 0)
      setOffset(
        Math.max(0, Math.floor((list.data.total - 1) / PAGE_SIZE) * PAGE_SIZE)
      );
  }, [list.data, offset]);
  const newButton = React.useRef<HTMLButtonElement>(null);
  const lastButton = React.useRef<string | null>(null);
  const restoreFocus = () => {
    requestAnimationFrame(() => {
      const candidate =
        lastButton.current && document.getElementById(lastButton.current);
      (candidate || newButton.current)?.focus();
    });
  };
  const actionMutation = useMutation({
    mutationFn: async ({
      item,
      action,
    }: {
      item: AdminNotice;
      action: NoticeAction;
    }) => {
      await changeNoticeStatus(item, action);
    },
    retry: false,
    onSuccess: async (_, v) => {
      toast.success(
        v.action === 'publish'
          ? 'Notice published'
          : v.action === 'withdraw'
            ? 'Notice withdrawn'
            : 'Notice deleted'
      );
      setError('');
      setIntent(null);
      await cache.invalidateQueries({ queryKey: noticesKey });
    },
    onError: async (err) => {
      setIntent(null);
      if (err instanceof APIError && [404, 409].includes(err.status)) {
        setError(
          'The notice has changed or is no longer available. No changes were made by this action. Review the updated announcement before trying again.'
        );
        // Keep mutation controls disabled until the refreshed list is available.
        await cache.invalidateQueries({ queryKey: noticesKey });
        return;
      }
      setError(
        err instanceof Error ? err.message : 'The notice could not be updated.'
      );
    },
  });
  const confirming = useConfirmationDialog({
    title: intent ? `${actionLabels[intent.action]} this notice?` : 'Confirm',
    description: intent && (
      <>
        <span
          className="block max-h-[40vh] space-y-2 overflow-y-auto rounded-lg border border-[--border] p-3 text-start"
          tabIndex={0}
          role="region"
          aria-label="Reviewed notice"
        >
          <span className="block text-xs font-medium text-[--muted-highlight]">
            {SEVERITY_LABELS[intent.item.severity]}
          </span>
          <strong className="block break-words">{intent.item.title}</strong>
          <span className="block whitespace-pre-wrap break-words text-sm">
            {intent.item.body}
          </span>
          <span className="block break-words text-sm font-medium">
            <Placement item={intent.item} />
          </span>
          <span className="block text-xs text-[--muted-highlight]">
            {intent.item.startsAt !== null
              ? 'Starts ' + date(intent.item.startsAt) + ' · '
              : ''}
            {intent.item.expiresAt !== null
              ? 'Ends ' + date(intent.item.expiresAt)
              : 'No end time'}
          </span>
        </span>
        <span className="mt-3 block">
          {intent.action === 'delete' ? (
            'This permanently removes the notice.'
          ) : intent.action === 'withdraw' ? (
            'Viewers will no longer see this notice. You can publish it again later.'
          ) : (
            <>
              It will appear{' '}
              {intent.item.target
                ? 'only on the selected title page'
                : 'for everyone'}
              {intent.item.startsAt !== null && intent.item.startsAt > now
                ? ' at the scheduled start time.'
                : ' as soon as it is published.'}
            </>
          )}
        </span>
      </>
    ),
    actionText: intent ? actionLabels[intent.action] : 'Confirm',
    actionIntent: intent?.action === 'publish' ? 'primary' : 'alert-subtle',
    onConfirm: () => {
      if (intent && !actionMutation.isPending) actionMutation.mutate(intent);
    },
  });
  const ask = (action: NoticeAction, item: AdminNotice) => {
    setIntent({ item, action });
    setError('');
    confirming.open();
  };
  if (history)
    return (
      <DashboardPage
        actions={
          <Button intent="gray-basic" onClick={() => setHistory(false)}>
            {tr('Back to notices', 'Voltar aos avisos')}
          </Button>
        }
      >
        <NotificationHistory />
      </DashboardPage>
    );
  return (
    <DashboardPage
      actions={
        editing === undefined ? (
          <>
            <Button
              intent="gray-basic"
              leftIcon={<BiHistory aria-hidden />}
              onClick={() => setHistory(true)}
            >
              {tr('History', 'Histórico')}
            </Button>
            <Button
              ref={newButton}
              disabled={actionMutation.isPending}
              leftIcon={<BiPlus aria-hidden />}
              onClick={() => {
                setEditing(null);
                setError('');
                lastButton.current = null;
              }}
            >
              New notice
            </Button>
          </>
        ) : null
      }
    >
      <ConfirmationDialog {...confirming} />
      {editing !== undefined ? (
        <Editor
          key={editing?.id ?? 'new'}
          notice={editing}
          onCancel={() => {
            setEditing(undefined);
            restoreFocus();
          }}
          onSaved={(item) => {
            toast.success(
              editing
                ? 'Notice updated'
                : 'Draft saved. Publish it when you are ready.'
            );
            if (!editing) setOffset(0);
            lastButton.current = 'edit-notice-' + item.id;
            void cache.invalidateQueries({ queryKey: noticesKey });
            setEditing(undefined);
            restoreFocus();
          }}
        />
      ) : (
        <>
          {error && (
            <p
              role="alert"
              className="mb-3 rounded-lg border border-red-500/40 px-3 py-2 text-sm"
            >
              {error}
            </p>
          )}
          <DashboardQueryBoundary
            query={list}
            errorTitle="Could not load announcements"
          >
            {({ items, total }) =>
              items.length === 0 ? (
                <Card className="flex min-h-44 flex-col items-center justify-center gap-2 p-6 text-center">
                  <BiBell
                    size={26}
                    aria-hidden
                    className="text-[--muted-highlight]"
                  />
                  <h2 className="font-semibold">No notices yet</h2>
                  <p className="max-w-sm text-sm text-[--muted-highlight]">
                    Create a notice for everyone, or leave a note on one movie
                    or series without interrupting the rest of the catalog.
                  </p>
                </Card>
              ) : (
                <section className="space-y-3" aria-label="Saved notices">
                  <h2 className="text-base font-semibold">
                    Saved notices{' '}
                    <span className="text-sm font-normal text-[--muted-highlight]">
                      ({total})
                    </span>
                  </h2>
                  {items.map((item) => {
                    const status = visibility(item, now);
                    const pastEnd =
                      item.expiresAt !== null && item.expiresAt <= now;
                    return (
                      <Card
                        key={item.id}
                        data-notice-id={item.id}
                        className="space-y-3 p-4 sm:p-5"
                      >
                        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                          <span
                            className={`rounded-full border px-2 py-0.5 text-xs font-medium ${statusStyle[status]}`}
                          >
                            {status}
                          </span>
                          <span className="text-xs text-[--muted-highlight]">
                            {SEVERITY_LABELS[item.severity]}
                          </span>
                        </div>
                        <div className="min-w-0">
                          <h3 className="break-words text-base font-semibold">
                            {item.title}
                          </h3>
                          <p className="mt-1 whitespace-pre-wrap break-words text-sm line-clamp-3">
                            {item.body}
                          </p>
                        </div>
                        <div className="min-w-0 space-y-1 break-words text-sm">
                          <p>
                            <Placement item={item} />
                          </p>
                          <p className="text-xs text-[--muted-highlight]">
                            {item.startsAt !== null
                              ? 'Starts ' + date(item.startsAt) + ' · '
                              : ''}
                            {item.expiresAt !== null
                              ? 'Ends ' + date(item.expiresAt) + ' · '
                              : ''}
                            Updated {date(item.updatedAt)}
                          </p>
                        </div>
                        <div className="flex flex-wrap gap-2">
                          <Button
                            size="sm"
                            id={'edit-notice-' + item.id}
                            intent="gray-subtle"
                            disabled={actionMutation.isPending}
                            onClick={() => {
                              lastButton.current = 'edit-notice-' + item.id;
                              setEditing(item);
                              setError('');
                            }}
                          >
                            Edit
                          </Button>
                          {item.status !== 'published' && !pastEnd && (
                            <Button
                              size="sm"
                              intent="primary"
                              disabled={actionMutation.isPending}
                              onClick={() => ask('publish', item)}
                            >
                              Publish
                            </Button>
                          )}
                          {item.status === 'published' ? (
                            <Button
                              size="sm"
                              intent="warning-outline"
                              disabled={actionMutation.isPending}
                              onClick={() => ask('withdraw', item)}
                            >
                              Withdraw
                            </Button>
                          ) : (
                            <Button
                              size="sm"
                              intent="gray-basic"
                              disabled={actionMutation.isPending}
                              onClick={() => ask('delete', item)}
                            >
                              Delete
                            </Button>
                          )}
                        </div>
                        {pastEnd && item.status !== 'published' && (
                          <p className="text-xs text-[--muted-highlight]">
                            Change or clear the past end time to publish this
                            notice.
                          </p>
                        )}
                      </Card>
                    );
                  })}
                  {total > PAGE_SIZE && (
                    <nav
                      className="flex flex-wrap items-center justify-between gap-2"
                      aria-label="Notice pages"
                    >
                      <Button
                        size="sm"
                        intent="gray-subtle"
                        disabled={actionMutation.isPending || offset === 0}
                        onClick={() =>
                          setOffset(Math.max(0, offset - PAGE_SIZE))
                        }
                      >
                        Previous page
                      </Button>
                      <span className="text-xs text-[--muted-highlight]">
                        {offset + 1}–{Math.min(total, offset + PAGE_SIZE)} of{' '}
                        {total}
                      </span>
                      <Button
                        size="sm"
                        intent="gray-subtle"
                        disabled={
                          actionMutation.isPending ||
                          offset + PAGE_SIZE >= total
                        }
                        onClick={() => setOffset(offset + PAGE_SIZE)}
                      >
                        Next page
                      </Button>
                    </nav>
                  )}
                </section>
              )
            }
          </DashboardQueryBoundary>
        </>
      )}
    </DashboardPage>
  );
}
