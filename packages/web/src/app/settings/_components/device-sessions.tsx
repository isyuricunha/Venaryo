import React from 'react';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Button } from '@aiostreams/ui/button';
import { Modal } from '@aiostreams/ui/modal';
import { useSession } from '@/lib/jellyfin/session';
import { useKey } from '@/lib/jellyfin/queries';
import { LuMonitorSmartphone } from 'react-icons/lu';

interface Session {
  id: string;
  current: boolean;
  device: string | null;
  client: string | null;
  version: string | null;
  lastUsedAt: number | null;
}

interface Sessions {
  managed: boolean;
  sessions: Session[];
  total: number;
  pageSize: number;
}

const time = (value: number | null) =>
  value === null ? t`Unknown` : new Date(value).toLocaleString();

export function DeviceSessionsDialog({ onClose }: { onClose(): void }) {
  const { client } = useSession();
  const qc = useQueryClient();
  const key = [...useKey(), 'viewer-sessions'];
  const [page, setPage] = React.useState(0);
  const [pending, setPending] = React.useState<Session | 'all' | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [failure, setFailure] = React.useState(false);
  const query = useQuery({
    queryKey: [...key, page],
    queryFn: () => client.get<Sessions>('/Venaryo/Sessions', { page }),
    retry: false,
    staleTime: 15_000,
  });
  const revoke = async () => {
    if (!pending || busy) return;
    setBusy(true);
    setFailure(false);
    try {
      await (pending === 'all'
        ? client.post('/Venaryo/Sessions/RevokeOthers', {})
        : client.post('/Venaryo/Sessions/Revoke', { id: pending.id }));
      setPending(null);
      setPage(0);
      await qc.invalidateQueries({ queryKey: key });
      toast.success(t`Signed out successfully`);
    } catch {
      setFailure(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      data-ui="dialog"
      data-name="device-sessions"
      open
      onOpenChange={(next) => !next && !busy && onClose()}
      title={t`Devices and sessions`}
      description={t`Manage signed-in devices without signing out this one.`}
    >
      <div className="space-y-4">
        {query.isPending ? (
          <p role="status" className="text-sm">
            <Trans>Loading devices…</Trans>
          </p>
        ) : query.isError ? (
          <div role="alert" className="space-y-2 text-sm">
            <p>
              <Trans>Couldn't load devices.</Trans>
            </p>
            <Button intent="gray-outline" onClick={() => void query.refetch()}>
              <Trans>Retry</Trans>
            </Button>
          </div>
        ) : !query.data?.managed ? (
          <p className="text-sm text-[--muted]">
            <Trans>
              Sign out and sign in again to manage devices with this account.
            </Trans>
          </p>
        ) : (
          <>
            <div className="max-h-[45vh] space-y-2 overflow-y-auto pr-1">
              {query.data.sessions.map((session) => {
                const lastUsed = time(session.lastUsedAt);
                return (
                  <div
                    key={session.id}
                    className="flex flex-col gap-3 rounded-xl border border-white/10 p-3 sm:flex-row sm:items-center"
                  >
                    <div className="flex min-w-0 flex-1 items-start gap-3">
                      <LuMonitorSmartphone
                        aria-hidden
                        className="mt-1 size-5 shrink-0 text-[--muted]"
                      />
                      <div className="min-w-0 break-words">
                        <p className="font-medium">
                          {(session.device && session.device !== 'Unknown'
                            ? session.device
                            : null) ||
                            (session.client && session.client !== 'Unknown'
                              ? session.client
                              : null) ||
                            t`Unknown device`}
                        </p>
                        {session.current && (
                          <p className="text-sm text-[--muted]">
                            <Trans>This device</Trans>
                          </p>
                        )}
                        {session.client && (
                          <p className="text-sm text-[--muted]">
                            {session.client} {session.version}
                          </p>
                        )}
                        <p className="text-xs text-[--muted]">
                          <Trans>Last used: {lastUsed}</Trans>
                        </p>
                      </div>
                    </div>
                    {!session.current && (
                      <Button
                        intent="gray-outline"
                        disabled={busy || !!pending}
                        onClick={() => setPending(session)}
                      >
                        <Trans>Sign out</Trans>
                      </Button>
                    )}
                  </div>
                );
              })}
            </div>
            {(page > 0 ||
              (page + 1) * query.data.pageSize < query.data.total) && (
              <div className="flex items-center justify-between gap-2">
                <Button
                  intent="gray-outline"
                  disabled={!page || busy || !!pending}
                  onClick={() => setPage((p) => Math.max(0, p - 1))}
                >
                  <Trans>Previous</Trans>
                </Button>
                <Button
                  intent="gray-outline"
                  disabled={
                    (page + 1) * query.data.pageSize >= query.data.total ||
                    busy ||
                    !!pending
                  }
                  onClick={() => setPage((p) => p + 1)}
                >
                  <Trans>Next</Trans>
                </Button>
              </div>
            )}
            {query.data.total > 1 && (
              <Button
                intent="gray-outline"
                className="w-full"
                disabled={busy || !!pending}
                onClick={() => setPending('all')}
              >
                <Trans>Sign out all other devices</Trans>
              </Button>
            )}
            <p className="text-xs text-[--muted]">
              <Trans>
                Last use is approximate. Older sessions may need a new sign-in
                to appear here. Existing external playback connections cannot
                always be stopped immediately.
              </Trans>
            </p>
          </>
        )}
        {pending && (
          <div
            role="group"
            aria-label={t`Confirm sign out`}
            className="space-y-3 rounded-xl border border-white/10 p-3"
          >
            <p className="text-sm">
              {pending === 'all'
                ? t`Sign out every other listed device? This device will stay signed in.`
                : t`Sign out this device? It will need to sign in again.`}
            </p>
            {failure && (
              <p role="alert" className="text-sm text-red-300">
                <Trans>Couldn't sign out the device. Please try again.</Trans>
              </p>
            )}
            <div className="flex flex-wrap justify-end gap-2">
              <Button
                intent="gray-outline"
                disabled={busy}
                onClick={() => {
                  setPending(null);
                  setFailure(false);
                }}
              >
                <Trans>Cancel</Trans>
              </Button>
              <Button
                intent="white"
                loading={busy}
                onClick={() => void revoke()}
              >
                <Trans>Confirm sign out</Trans>
              </Button>
            </div>
          </div>
        )}
        <div className="flex justify-end">
          <Button intent="gray-outline" disabled={busy} onClick={onClose}>
            <Trans>Done</Trans>
          </Button>
        </div>
      </div>
    </Modal>
  );
}
