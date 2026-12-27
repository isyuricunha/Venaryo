import { t } from '@lingui/core/macro';
import { Button } from '@aiostreams/ui/button';
import { Modal } from '@aiostreams/ui/modal';
import { storage } from '@/lib/storage';
import { useReachable } from '@/lib/jellyfin/connection';
import React from 'react';
import { Trans } from '@lingui/react/macro';
import { appBridge, ask } from '@/lib/hosts/shell/bridge';
import { useSession } from '@/lib/jellyfin/session';
import { useFeature } from '@/lib/jellyfin/server-info';
import { ownerOf } from '@/lib/hosts/shell/device-notices';

const path = '/Venaryo/Notices/Device';
// The decision belongs to this installation, server and viewer. Restored
// sessions follow the same path as a fresh login after an app update.
export function DeviceNotices({ invite = false }: { invite?: boolean }) {
  const { client, user } = useSession();
  const supported = useFeature('deviceNotices');
  const online = useReachable();
  if (!appBridge()?.deviceNotices || !supported || !user.Id) return null;
  const owner = ownerOf(client, user.Id);
  const key = 'venaryo-device-notice-invite:' + owner;
  if (
    invite &&
    (!online ||
      !client.base.startsWith('https://') ||
      storage.get<boolean>(key))
  )
    return null;
  return (
    <DeviceControl key={owner} owner={owner} decision={key} invite={invite} />
  );
}

function DeviceControl({
  owner,
  decision,
  invite,
}: {
  owner: string;
  decision: string;
  invite: boolean;
}) {
  const { client } = useSession();
  const bridge = appBridge();
  const episodes = useFeature('discovery');
  const [ready, setReady] = React.useState(false);
  const [dismissed, setDismissed] = React.useState(false);
  const [attempted, setAttempted] = React.useState(false);
  const [enabled, setEnabled] = React.useState(false);
  const [busy, setBusy] = React.useState(true);
  const [failed, setFailed] = React.useState(false);
  const current = React.useRef(false);
  React.useEffect(() => {
    let cancelled = false;
    current.current = true;
    void ask(
      { type: 'device-notices', action: 'status', owner },
      'device-notice-state',
      { timeoutMs: 5000 }
    )
      .then((m) => {
        if (cancelled) return;
        if (m.enabled) storage.set(decision, true);
        setEnabled(m.enabled);
        setReady(true);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      })
      .finally(() => {
        if (!cancelled) setBusy(false);
      });
    return () => {
      cancelled = true;
      current.current = false;
    };
  }, [decision, owner]);
  if (!bridge) return null;
  const secure = client.base.startsWith('https://');
  async function toggle() {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    try {
      const grant = enabled
        ? undefined
        : (
            await client.request<{ grant: string }>('POST', path, {
              connectivity: false,
            })
          ).grant;
      if (!current.current) return;
      const result = await ask(
        {
          type: 'device-notices',
          action: enabled ? 'off' : 'on',
          owner,
          url: client.url(path),
          grant,
        },
        'device-notice-state',
        { timeoutMs: 90000 }
      );
      if (!current.current) return;
      storage.set(decision, true);
      setFailed(result.enabled === enabled);
      setEnabled(result.enabled);
      if (invite && !result.enabled) setAttempted(true);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  const failure = failed && (
    <p role="alert" className="mt-2 text-sm text-amber-200">
      <Trans>
        Could not change notifications. Check system permissions and try again.
      </Trans>
    </p>
  );
  if (invite) {
    if (!ready || enabled || dismissed) return null;
    function dismiss() {
      if (busy) return;
      storage.set(decision, true);
      setDismissed(true);
    }
    return (
      <Modal
        data-ui="dialog"
        data-name="notification-invite"
        open
        onOpenChange={(open) => {
          if (!open) dismiss();
        }}
        contentClass="max-w-md"
        title={episodes ? t`Never miss a new episode` : t`Stay up to date`}
        description={
          episodes
            ? t`Get notifications on this device for new episodes of series you follow and announcements from your server. You can change this later in Notices.`
            : t`Get announcements from your server on this device. You can change this later in Notices.`
        }
      >
        {failure}
        <div className="flex flex-col-reverse gap-2 pt-2 sm:flex-row sm:justify-end">
          <Button
            intent="gray-outline"
            className="rounded-full"
            disabled={busy}
            onClick={dismiss}
          >
            {attempted ? t`Close` : t`Not now`}
          </Button>
          {!attempted && (
            <Button
              intent="white"
              className="rounded-full"
              disabled={busy}
              loading={busy}
              onClick={() => void toggle()}
            >
              <Trans>Enable notifications</Trans>
            </Button>
          )}
        </div>
      </Modal>
    );
  }
  return (
    <div className="mb-5 max-w-3xl rounded-xl border border-white/15 p-4">
      <label className="flex min-h-11 cursor-pointer items-center gap-3 font-semibold">
        <input
          className="size-5 shrink-0"
          type="checkbox"
          checked={enabled}
          disabled={busy || (!secure && !enabled)}
          onChange={() => void toggle()}
        />
        <Trans>Notifications on this device</Trans>
      </label>
      <p className="text-sm text-gray-300">
        {!secure ? (
          <Trans>Connect over HTTPS to enable notifications.</Trans>
        ) : bridge.platform === 'android' ? (
          <Trans>
            Android checks for selected unread notices about every 15 minutes.
            Battery settings may delay delivery.
          </Trans>
        ) : (
          <Trans>
            Venaryo starts a background check at sign-in and checks every five
            minutes, even with the window closed.
          </Trans>
        )}
      </p>
      {failure}
    </div>
  );
}
