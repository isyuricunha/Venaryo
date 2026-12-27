import React from 'react';
import { toast } from 'sonner';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BiTrash, BiSearch, BiInfoCircle, BiMailSend } from 'react-icons/bi';
import { DashboardPage } from '@/app/dashboard/dashboard-page';
import { Card } from '@aiostreams/ui/card';
import { Button, IconButton } from '@aiostreams/ui/button';
import { TextInput } from '@aiostreams/ui/text-input';
import { NumberInput } from '@aiostreams/ui/number-input';
import { Select } from '@aiostreams/ui/select';
import { Checkbox } from '@aiostreams/ui/checkbox';
import { Modal } from '@aiostreams/ui/modal';
import {
  ConfirmationDialog,
  useConfirmationDialog,
} from '@aiostreams/ui/shared/confirmation-dialog';
import { DashboardQueryBoundary } from '@/components/shared/dashboard-query-boundary';
import { useDebounce } from '@aiostreams/ui/hooks/debounce';
import { api } from '@/lib/api';
import { formatDateTime } from '@aiostreams/ui/core/format';
import { copyToClipboard } from '@aiostreams/ui/utils/clipboard';

interface ViewerControls {
  episodes?: {
    minutes: number;
    last: number | null;
    next: number | null;
    running: boolean;
    workers: number;
    pending?: number;
    history?: {
      id: string;
      started: number;
      finished: number;
      checked: number;
      skipped: number;
      alerts: number;
      delivered: number;
      retries: number;
      abandoned: number;
      errors: number;
      failures: Record<string, number>;
    }[];
    checked: number;
    alerts: number;
    errors: number;
    skipped: number;
  };
  source: string | null;
  profiles: { id: string; name: string }[];
  blocked: string[];
  maintenance: boolean;
  enabled: boolean;
  configured: boolean;
  destinations?: string[];
  status: string;
  limit: number;
}
interface UserItem {
  displayName?: string | null;
  uuid: string;
  createdAt: string;
  updatedAt: string;
  accessedAt: string;
  requests24h: number;
}
interface UserList {
  items: UserItem[];
  total: number;
  page: number;
  limit: number;
  pages: number;
}
interface UserDetail extends UserItem {
  recentErrorStages: { stage: string; count: number }[];
}

const PAGE_SIZES = ['10', '25', '50', '100'];

export function UsersPage() {
  return <UserManagement />;
}

export function UserManagement({ embedded = false }: { embedded?: boolean }) {
  const qc = useQueryClient();
  const [page, setPage] = React.useState(1);
  const [limit, setLimit] = React.useState(embedded ? 50 : 25);
  const [q, setQ] = React.useState('');
  const [sort, setSort] = React.useState('created_at');
  const [dir, setDir] = React.useState<'asc' | 'desc'>('desc');
  const dq = useDebounce(embedded ? '' : q, 300);
  const needle = embedded ? q.trim().toLowerCase() : '';
  const matches = (name: string) => name.toLowerCase().includes(needle);
  const [detail, setDetail] = React.useState<UserDetail | null>(null);
  // Row selection — keyed by uuid so it survives page changes.
  const [selected, setSelected] = React.useState<Set<string>>(new Set());
  // Match-all-on-server confirmation typing.
  const [allMatchingText, setAllMatchingText] = React.useState('');
  const [allMatchingOpen, setAllMatchingOpen] = React.useState(false);
  // Inline "jump to page" state.
  const [pageInput, setPageInput] = React.useState<number>(1);
  React.useEffect(() => setPageInput(page), [page]);

  const list = useQuery({
    queryKey: ['dashboard', 'users', page, limit, dq, sort, dir],
    queryFn: () =>
      api<UserList>(
        `/dashboard/users?page=${page}&limit=${limit}&q=${encodeURIComponent(dq)}&sort=${sort}&dir=${dir}`
      ),
    staleTime: 10_000,
    refetchInterval: 30_000,
  });

  const [failuresOnly, setFailuresOnly] = React.useState(false);
  const controls = useQuery({
    queryKey: ['dashboard', 'viewer-controls', failuresOnly],
    placeholderData: (previous) => previous,
    queryFn: () =>
      api<ViewerControls>(
        failuresOnly
          ? '/dashboard/viewer-controls?failures=1'
          : '/dashboard/viewer-controls'
      ),
    refetchInterval: 30000,
  });
  const access = controls.data;
  const [url, setUrl] = React.useState('');
  const update = useMutation({
    mutationFn: (body: Record<string, unknown>) =>
      api('PUT /dashboard/viewer-controls', { body }),
    onSuccess: async () => {
      setUrl('');
      await controls.refetch();
      toast.success('Access settings saved.');
    },
    onError: () =>
      toast.error('Could not save. Check the source account and webhook URL.'),
  });
  const blockButton = (uuid: string, profile?: string) => {
    if (!access || (!profile && uuid === access.source)) return null;
    const blocked = access.blocked.includes(
      profile ? uuid + ':' + profile : uuid
    );
    return (
      <Button
        size="sm"
        intent="gray-outline"
        disabled={update.isPending}
        onClick={() => {
          if (
            blocked ||
            window.confirm(
              'Block access for this viewer? Their history will be preserved.'
            )
          )
            update.mutate({ action: 'block', uuid, profile, value: !blocked });
        }}
      >
        {blocked ? 'Unblock' : 'Block'}
      </Button>
    );
  };
  const del = useMutation({
    mutationFn: (uuid: string) => api(`DELETE /dashboard/users/${uuid}`),
    onSuccess: () => {
      toast.success('User config deleted.');
      qc.invalidateQueries({ queryKey: ['dashboard', 'users'] });
    },
    onError: (e: any) => toast.error(e?.message ?? 'Delete failed'),
  });

  const sendReset = useMutation({
    mutationFn: (uuid: string) =>
      api(`POST /dashboard/invites/users/${uuid}/reset-link`, { body: {} }),
    onSuccess: () => toast.success('Password reset link sent'),
    onError: (err) =>
      toast.error(
        err instanceof Error ? err.message : 'Failed to send reset link'
      ),
  });

  const batchDel = useMutation({
    mutationFn: (body: {
      uuids?: string[];
      allMatching?: boolean;
      q?: string;
    }) => api<{ deleted: number }>('DELETE /dashboard/users', { body }),
    onSuccess: (r) => {
      toast.success(
        `Deleted ${r.deleted} user config${r.deleted === 1 ? '' : 's'}.`
      );
      setSelected(new Set());
      qc.invalidateQueries({ queryKey: ['dashboard', 'users'] });
    },
    onError: (e: any) => toast.error(e?.message ?? 'Batch delete failed'),
  });

  const [pendingDelete, setPendingDelete] = React.useState<string | null>(null);
  const confirm = useConfirmationDialog({
    title: 'Delete user config',
    description:
      'This permanently deletes this user configuration. This cannot be undone.',
    actionText: 'Delete',
    actionIntent: 'alert-subtle',
    onConfirm: () => {
      if (pendingDelete) del.mutate(pendingDelete);
    },
  });

  const batchConfirm = useConfirmationDialog({
    title: `Delete ${selected.size} selected`,
    description: `This permanently deletes ${selected.size} user configurations. This cannot be undone.`,
    actionText: 'Delete',
    actionIntent: 'alert-subtle',
    onConfirm: () => batchDel.mutate({ uuids: [...selected] }),
  });

  const toggleSort = (col: string) => {
    if (sort === col) setDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    else {
      setSort(col);
      setDir('desc');
    }
  };

  const openDetail = async (uuid: string) => {
    try {
      setDetail(await api<UserDetail>(`/dashboard/users/${uuid}`));
    } catch (e: any) {
      toast.error(e?.message ?? 'Failed to load user');
    }
  };

  const d = list.data;
  const pageItems = (d?.items ?? []).filter(
    (u) => !needle || matches(u.displayName ?? '') || matches(u.uuid)
  );
  const profiles =
    access?.profiles.filter((p) => !needle || matches(p.name)) ?? [];
  const allOnPageSelected =
    pageItems.length > 0 && pageItems.every((u) => selected.has(u.uuid));
  const someOnPageSelected =
    pageItems.some((u) => selected.has(u.uuid)) && !allOnPageSelected;

  const toggleAllOnPage = (v: boolean | 'indeterminate') => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (v === true) for (const u of pageItems) next.add(u.uuid);
      else for (const u of pageItems) next.delete(u.uuid);
      return next;
    });
  };

  const toggleRow = (uuid: string, v: boolean | 'indeterminate') => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (v === true) next.add(uuid);
      else next.delete(uuid);
      return next;
    });
  };

  const rowActions = (u: UserItem) => (
    <div className="flex items-center justify-end gap-1">
      {blockButton(u.uuid)}
      <IconButton
        size="sm"
        intent="gray-subtle"
        icon={<BiInfoCircle />}
        aria-label="Details"
        onClick={() => openDetail(u.uuid)}
      />
      <IconButton
        size="sm"
        intent="gray-subtle"
        icon={<BiMailSend />}
        aria-label="Send password reset link"
        disabled={sendReset.isPending}
        onClick={() => {
          if (
            window.confirm(
              'Send a password reset link to ' + (u.displayName || u.uuid) + '?'
            )
          )
            sendReset.mutate(u.uuid);
        }}
      />
      {(!embedded || (access && u.uuid !== access.source)) && (
        <IconButton
          size="sm"
          intent="alert-subtle"
          icon={<BiTrash />}
          aria-label="Delete"
          onClick={() => {
            setPendingDelete(u.uuid);
            confirm.open();
          }}
        />
      )}
    </div>
  );
  const search = (
    <div className="flex flex-col page-sm:flex-row gap-3 page-sm:items-center">
      <TextInput
        leftIcon={<BiSearch />}
        placeholder={
          embedded
            ? d && d.pages > 1
              ? 'Filter this page by name or UUID…'
              : 'Filter by name or UUID…'
            : 'Search by UUID…'
        }
        value={q}
        onValueChange={(v) => {
          setQ(v);
          if (!embedded) setPage(1);
        }}
        className="flex-1"
      />
      {(!embedded || (d?.total ?? 0) > 50 || limit !== 50) && (
        <div className="flex items-center gap-2">
          <span className="text-xs text-[--muted]">Per page</span>
          <Select
            value={String(limit)}
            options={PAGE_SIZES.map((s) => ({ label: s, value: s }))}
            onValueChange={(v) => {
              setLimit(Number(v) || 25);
              setPage(1);
            }}
            className="w-24"
          />
        </div>
      )}
    </div>
  );
  const content = (
    <>
      {embedded && search}
      {controls.isError && <p role="alert">Unable to load viewer controls.</p>}
      {access && (
        <Card className="p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-semibold">Viewer access</h2>
              <p className="text-sm text-[--muted]">
                Maintenance {access.maintenance ? 'on' : 'off'} · Administrators
                and the source owner retain access.
              </p>
            </div>
            <Button
              intent="gray-outline"
              disabled={
                update.isPending || (!access.source && !access.maintenance)
              }
              onClick={() => {
                if (
                  access.maintenance ||
                  window.confirm(
                    'Enable maintenance? Viewers will lose access until it is turned off.'
                  )
                )
                  update.mutate({
                    action: 'maintenance',
                    value: !access.maintenance,
                  });
              }}
            >
              {access.maintenance ? 'End maintenance' : 'Start maintenance'}
            </Button>
          </div>
          {!access.source && (
            <p>Select a source configuration in Mail first.</p>
          )}
          <details open={embedded || undefined}>
            <summary className="cursor-pointer">
              Source profiles · {access.profiles.length} / {access.limit}
            </summary>
            {profiles.length === 0 && needle && (
              <p className="py-2 text-sm text-[--muted]">
                No matching profiles.
              </p>
            )}
            {profiles.map((p) => (
              <div
                className="flex justify-between items-center py-2"
                key={p.id}
              >
                <span className="min-w-0 truncate">{p.name}</span>
                {blockButton(access.source!, p.id)}
              </div>
            ))}
          </details>
          {access.episodes && (
            <details>
              <summary className="cursor-pointer">
                Personal episode alerts ·{' '}
                {access.episodes.running
                  ? 'Checking now'
                  : access.episodes.minutes
                    ? `Every ${access.episodes.minutes} min`
                    : 'Paused'}
              </summary>
              <div role="status" className="space-y-1 text-sm my-3">
                <p>
                  Last check ·{' '}
                  {access.episodes.last
                    ? new Date(access.episodes.last).toLocaleString()
                    : 'Pending'}
                </p>
                <p>
                  Next check ·{' '}
                  {access.episodes.next
                    ? new Date(access.episodes.next).toLocaleString()
                    : access.episodes.running
                      ? 'After this cycle'
                      : 'Paused'}
                </p>
                <p>
                  {access.episodes.checked} subscriptions checked ·{' '}
                  {access.episodes.alerts} alerts · {access.episodes.skipped}{' '}
                  profiles skipped · {access.episodes.errors} errors
                </p>
              </div>
              {access.episodes.history && (
                <details className="my-3 text-sm">
                  <summary className="cursor-pointer font-medium">
                    Check history · {access.episodes.pending ?? 0} Discord
                    deliveries pending
                  </summary>
                  <p className="my-2 text-[--muted]">
                    Latest 50 checks within 30 days
                  </p>
                  <label className="inline-flex gap-2 items-center">
                    <input
                      type="checkbox"
                      checked={failuresOnly}
                      onChange={(e) => setFailuresOnly(e.target.checked)}
                    />
                    Only checks with failures
                  </label>
                  <ol className="max-h-80 overflow-y-auto divide-y">
                    {!access.episodes.history.length && (
                      <li>
                        {failuresOnly
                          ? 'No failures recorded.'
                          : 'No completed checks yet.'}
                      </li>
                    )}
                    {access.episodes.history.map((entry) => (
                      <li key={entry.id} className="py-2 space-y-1">
                        <div className="font-medium">
                          {new Date(entry.finished).toLocaleString()} ·{' '}
                          {Math.max(
                            0,
                            (entry.finished - entry.started) / 1000
                          ).toFixed(1)}{' '}
                          s
                        </div>
                        <p>
                          {entry.checked} checked · {entry.skipped} skipped ·{' '}
                          {entry.alerts} alerts
                        </p>
                        <p>
                          Discord · {entry.delivered} delivered ·{' '}
                          {entry.retries} retries scheduled · {entry.abandoned}{' '}
                          failed permanently
                        </p>
                        {entry.errors > 0 && (
                          <p className="text-amber-600 dark:text-amber-400">
                            {Object.entries(entry.failures)
                              .map(([cause, count]) => cause + ' × ' + count)
                              .join(' · ')}
                          </p>
                        )}
                      </li>
                    ))}
                  </ol>
                </details>
              )}
              <form
                className="flex flex-wrap gap-3 items-end"
                onSubmit={(event) => {
                  event.preventDefault();
                  update.mutate({
                    action: 'episodes',
                    minutes: Number(
                      new FormData(event.currentTarget).get('minutes')
                    ),
                  });
                }}
              >
                <label className="grid gap-1 text-sm">
                  Minutes between checks
                  <input
                    key={access.episodes.minutes}
                    className="rounded-md border bg-transparent p-2"
                    type="number"
                    name="minutes"
                    required
                    min={0}
                    max={1440}
                    step={1}
                    defaultValue={access.episodes.minutes}
                  />
                </label>
                <Button
                  type="submit"
                  intent="gray-outline"
                  disabled={update.isPending}
                >
                  Save interval
                </Button>
              </form>
              <p className="text-sm text-[--muted] mt-2">
                Set 0 to pause. The server checks up to{' '}
                {access.episodes.workers} profiles at once, even when all
                players are closed.
              </p>
            </details>
          )}
          <details>
            <summary className="cursor-pointer">
              Discord catalog notifications ·{' '}
              {access.enabled ? 'Enabled' : 'Off'}
            </summary>
            <p className="text-sm text-[--muted] my-2">
              Checks release shelves every 5 minutes. The first scan records
              existing titles silently. Series, anime and episodes need a
              release date within the last 24 hours. Add up to 10 Discord
              destinations.
            </p>
            <p className="text-sm my-2" role="status">
              {access.status}
            </p>
            {access.destinations?.map((id, index) => (
              <div
                className="flex gap-3 items-center justify-between mb-2"
                key={id}
              >
                <span>
                  Webhook {index + 1} · {id.slice(0, 8)}
                </span>
                <Button
                  intent="gray-outline"
                  disabled={update.isPending}
                  onClick={() => {
                    if (window.confirm('Remove this destination?'))
                      update.mutate({
                        action: 'alerts',
                        value: access.enabled,
                        removeId: id,
                      });
                  }}
                >
                  Remove
                </Button>
              </div>
            ))}
            <input
              className="w-full rounded-lg bg-black/30 px-3 py-2"
              type="password"
              autoComplete="off"
              aria-label="Discord webhook URL"
              placeholder={
                access.configured
                  ? 'Paste another webhook URL'
                  : 'https://discord.com/api/webhooks/…'
              }
              value={url}
              onChange={(e) => setUrl(e.target.value.trim())}
            />
            <div className="flex gap-2 flex-wrap mt-3">
              <Button
                intent="gray-outline"
                disabled={
                  update.isPending ||
                  !access.source ||
                  (!url && !access.configured)
                }
                onClick={() => {
                  if (
                    window.confirm(
                      'Enable catalog notifications for the saved Discord channels?'
                    )
                  )
                    update.mutate({
                      action: 'alerts',
                      value: true,
                      url,
                      append: !!url,
                    });
                }}
              >
                {url ? 'Add and enable' : 'Enable notifications'}
              </Button>
              {access.enabled && (
                <Button
                  intent="gray-outline"
                  disabled={update.isPending}
                  onClick={() =>
                    update.mutate({ action: 'alerts', value: false })
                  }
                >
                  Disable
                </Button>
              )}
              {access.configured && !access.destinations?.length && (
                <Button
                  intent="gray-outline"
                  disabled={update.isPending}
                  onClick={() => {
                    if (window.confirm('Remove the saved webhook?'))
                      update.mutate({
                        action: 'alerts',
                        value: false,
                        remove: true,
                      });
                  }}
                >
                  Remove
                </Button>
              )}
            </div>
          </details>
        </Card>
      )}
      {!embedded && search}
      {selected.size > 0 && (
        <Card className="p-3 flex flex-wrap items-center gap-3 border-brand/30 bg-brand/5">
          <span className="text-sm">{selected.size} selected</span>
          <Button
            size="sm"
            intent="gray-subtle"
            onClick={() => setSelected(new Set())}
          >
            Clear
          </Button>
          <Button
            size="sm"
            intent="alert-subtle"
            leftIcon={<BiTrash />}
            loading={batchDel.isPending}
            onClick={() => batchConfirm.open()}
          >
            Delete selected
          </Button>
          {dq && (
            <Button
              size="sm"
              intent="alert-outline"
              onClick={() => {
                setAllMatchingText('');
                setAllMatchingOpen(true);
              }}
            >
              Delete all matching filter
            </Button>
          )}
        </Card>
      )}

      <DashboardQueryBoundary query={list} errorTitle="Failed to load users">
        {() =>
          embedded ? (
            <Card className="min-w-0 divide-y divide-white/5 p-0">
              <h3 className="px-4 py-3 text-sm font-semibold">
                Accounts ·{' '}
                {needle
                  ? pageItems.length + ' of ' + (d?.items.length ?? 0)
                  : d?.total}
              </h3>
              {pageItems.map((u) => (
                <div
                  key={u.uuid}
                  className="flex flex-wrap items-center justify-between gap-2 px-4 py-3"
                >
                  <div className="min-w-0 flex-1 basis-44">
                    <div className="flex items-center gap-2">
                      <strong className="truncate text-sm">
                        {u.displayName ||
                          u.uuid.slice(0, 8) + '…' + u.uuid.slice(-4)}
                      </strong>
                      {u.uuid === access?.source && (
                        <span className="text-xs text-[--brand]">
                          Source owner
                        </span>
                      )}
                      {access?.blocked.includes(u.uuid) && (
                        <span className="text-xs text-red-400">Blocked</span>
                      )}
                    </div>
                    <div className="text-xs text-[--muted]">
                      Last accessed · {formatDateTime(u.accessedAt)}
                    </div>
                  </div>
                  {rowActions(u)}
                </div>
              ))}
              {!pageItems.length && (
                <p className="p-4 text-sm text-[--muted]">No users found.</p>
              )}
            </Card>
          ) : (
            <Card className="p-0 overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="text-[--muted] text-xs uppercase bg-white/[0.024]">
                    <tr className="text-left">
                      <th className="p-3 w-10">
                        <Checkbox
                          value={
                            allOnPageSelected
                              ? true
                              : someOnPageSelected
                                ? 'indeterminate'
                                : false
                          }
                          onValueChange={toggleAllOnPage}
                          aria-label="Select all on page"
                        />
                      </th>
                      <th className="p-3">UUID</th>
                      {(
                        [
                          ['created_at', 'Created'],
                          ['accessed_at', 'Last accessed'],
                        ] as const
                      ).map(([c, l]) => (
                        <th
                          key={c}
                          className="p-3 cursor-pointer select-none"
                          onClick={() => toggleSort(c)}
                        >
                          {l}
                          {sort === c ? (dir === 'asc' ? ' ▲' : ' ▼') : ''}
                        </th>
                      ))}
                      <th className="p-3 text-right">Req 24h</th>
                      <th className="p-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pageItems.map((u) => (
                      <tr
                        key={u.uuid}
                        className="border-t border-white/5 hover:bg-white/[0.018]"
                      >
                        <td className="p-3">
                          <Checkbox
                            value={selected.has(u.uuid)}
                            onValueChange={(v) => toggleRow(u.uuid, v)}
                            aria-label={`Select ${u.uuid}`}
                          />
                        </td>
                        <td
                          className="p-3 font-mono text-xs cursor-pointer"
                          title={u.uuid}
                          onClick={() =>
                            void copyToClipboard(u.uuid, {
                              onSuccess: () => toast.success('UUID copied'),
                              onError: () => toast.error('Copy failed'),
                            })
                          }
                        >
                          {u.displayName && (
                            <strong className="block">{u.displayName}</strong>
                          )}
                          {u.uuid.slice(0, 8)}…{u.uuid.slice(-4)}
                        </td>
                        <td className="p-3">{formatDateTime(u.createdAt)}</td>
                        <td className="p-3">{formatDateTime(u.accessedAt)}</td>
                        <td className="p-3 text-right tabular-nums">
                          {u.requests24h}
                        </td>
                        <td className="p-3">{rowActions(u)}</td>
                      </tr>
                    ))}
                    {d && pageItems.length === 0 && (
                      <tr>
                        <td
                          colSpan={6}
                          className="p-8 text-center text-[--muted]"
                        >
                          No users found.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </Card>
          )
        }
      </DashboardQueryBoundary>

      {d && (!embedded || d.pages > 1) && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs text-[--muted]">
            Showing {(d.page - 1) * d.limit + (pageItems.length > 0 ? 1 : 0)}–
            {Math.min(d.page * d.limit, d.total)} of {d.total}
          </span>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              intent="gray-outline"
              disabled={page <= 1}
              onClick={() => setPage(1)}
            >
              «
            </Button>
            <Button
              size="sm"
              intent="gray-outline"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
            >
              Prev
            </Button>
            <div className="flex items-center gap-1 text-xs text-[--muted]">
              Page
              <NumberInput
                value={pageInput}
                min={1}
                max={Math.max(1, d.pages)}
                onValueChange={(v) => setPageInput(Number(v) || 1)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    const next = Math.max(
                      1,
                      Math.min(d.pages || 1, Number(pageInput) || 1)
                    );
                    setPage(next);
                  }
                }}
                className="w-20"
              />
              / {d.pages || 1}
            </div>
            <Button
              size="sm"
              intent="gray-outline"
              disabled={page >= d.pages}
              onClick={() => setPage((p) => Math.min(d.pages || 1, p + 1))}
            >
              Next
            </Button>
            <Button
              size="sm"
              intent="gray-outline"
              disabled={page >= d.pages}
              onClick={() => setPage(d.pages || 1)}
            >
              »
            </Button>
          </div>
        </div>
      )}

      <Modal
        open={!!detail}
        onOpenChange={(o) => !o && setDetail(null)}
        title="User detail"
      >
        {detail && (
          <div className="space-y-3 text-sm">
            <div>
              <div className="text-xs text-[--muted]">UUID</div>
              <div className="font-mono break-all">{detail.uuid}</div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <div className="text-xs text-[--muted]">Created</div>
                {formatDateTime(detail.createdAt)}
              </div>
              <div>
                <div className="text-xs text-[--muted]">Updated</div>
                {formatDateTime(detail.updatedAt)}
              </div>
              <div>
                <div className="text-xs text-[--muted]">Last accessed</div>
                {formatDateTime(detail.accessedAt)}
              </div>
              <div>
                <div className="text-xs text-[--muted]">Requests 24h</div>
                {detail.requests24h}
              </div>
            </div>
            <div>
              <div className="text-xs text-[--muted] mb-1">
                Recent error stages
              </div>
              {detail.recentErrorStages.length ? (
                <ul className="space-y-1">
                  {detail.recentErrorStages.map((e) => (
                    <li key={e.stage} className="flex justify-between">
                      <span>{e.stage}</span>
                      <span className="tabular-nums text-[--muted]">
                        {e.count}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <span className="text-[--muted]">None</span>
              )}
            </div>
          </div>
        )}
      </Modal>

      <ConfirmationDialog {...confirm} />
      <ConfirmationDialog {...batchConfirm} />

      {/*
        Delete-all-matching dialog. Requires the admin to type DELETE to
        execute — the server side runs an unbounded DELETE on the filter, so a
        plain confirm dialog isn't enough friction.
      */}
      <Modal
        open={allMatchingOpen}
        onOpenChange={setAllMatchingOpen}
        title="Delete all users matching filter"
        footer={
          <div className="flex justify-end gap-2">
            <Button
              intent="gray-outline"
              size="sm"
              onClick={() => setAllMatchingOpen(false)}
            >
              Cancel
            </Button>
            <Button
              intent="alert-subtle"
              size="sm"
              disabled={allMatchingText !== 'DELETE' || batchDel.isPending}
              loading={batchDel.isPending}
              onClick={() => {
                batchDel.mutate({ allMatching: true, q: dq });
                setAllMatchingOpen(false);
              }}
            >
              Delete
            </Button>
          </div>
        }
      >
        <div className="space-y-3 text-sm">
          <p>
            This permanently deletes <strong>every</strong> user configuration
            matching your current search (
            <code className="font-mono">{dq || '<empty>'}</code>). This cannot
            be undone.
          </p>
          <p className="text-[--muted]">
            Type <code className="font-mono">DELETE</code> to confirm.
          </p>
          <TextInput
            value={allMatchingText}
            onValueChange={setAllMatchingText}
            placeholder="DELETE"
          />
        </div>
      </Modal>
    </>
  );
  return embedded ? (
    <section aria-label="User management" className="min-w-0 space-y-4">
      {content}
    </section>
  ) : (
    <DashboardPage
      className="space-y-4"
      description={d && `${d.total} configurations`}
    >
      {content}
    </DashboardPage>
  );
}
