import React from 'react';
import { Trans } from '@lingui/react/macro';
import { appBridge, ask } from '@/lib/hosts/shell/bridge';
import { useSession } from '@/lib/jellyfin/session';
import { useFeature } from '@/lib/jellyfin/server-info';
import { ownerOf } from '@/lib/hosts/shell/device-notices';

const path = '/Venaryo/Notices/Device';
export function DeviceNotices() {
  const { client, user } = useSession();
  const supported = useFeature('deviceNotices');
  const bridge = appBridge();
  const owner = ownerOf(client, user.Id!);
  const available = !!bridge?.deviceNotices && supported;
  const [enabled, setEnabled] = React.useState(false);
  const [busy, setBusy] = React.useState(true);
  const [failed, setFailed] = React.useState(false);
  const current = React.useRef(false);
  React.useEffect(() => {
    if (!available) return;
    current.current = true;
    void ask(
      { type: 'device-notices', action: 'status', owner },
      'device-notice-state',
      { timeoutMs: 5000 }
    )
      .then((m) => {
        if (current.current) setEnabled(m.enabled);
      })
      .catch(() => {
        if (current.current) setFailed(true);
      })
      .finally(() => {
        if (current.current) setBusy(false);
      });
    return () => {
      current.current = false;
    };
  }, [available, owner]);
  if (!available) return null;
  const secure = client.base.startsWith('https://');
  async function toggle() {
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
      setFailed(result.enabled === enabled);
      setEnabled(result.enabled);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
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
      {failed && (
        <p role="alert" className="mt-2 text-sm text-amber-200">
          <Trans>
            Could not change notifications. Check system permissions and try
            again.
          </Trans>
        </p>
      )}
    </div>
  );
}
