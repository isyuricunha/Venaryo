import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import type { UseQueryResult } from '@tanstack/react-query';
import { LuCast, LuMonitorSmartphone } from 'react-icons/lu';
import { Badge } from '@aiostreams/ui/badge';
import { Button } from '@aiostreams/ui/button';
import { Skeleton } from '@aiostreams/ui/skeleton';
import { useSession } from '@/lib/jellyfin/session';
import { landscapeUrls } from '@/lib/artwork/urls';
import { clock, itemTitle, itemSubtitle, ticksToMs } from '@/lib/format';
import { href, itemPath } from '@/lib/paths';
import { Anchor } from '@/components/anchor';
import { Artwork } from '@/components/media/cards';
import { useOpenRemoteSheet } from '@/features/remote/remote-sheet';
import {
  canSendToDevice,
  isCurrentDevice,
  type DeviceSnapshot,
} from '@/lib/remote/devices';
import type { SessionInfoDto } from '@/lib/jellyfin/types';

/** Keep the live device list separate from the possibly shared history. */
export function SessionsRow({
  query,
}: {
  query: UseQueryResult<DeviceSnapshot>;
}) {
  const openRemote = useOpenRemoteSheet();
  const playbackDetails =
    !query.isError && query.data?.playbackDetails === true;
  const sessions = query.data?.sessions ?? [];
  return (
    <section
      data-ui="own-devices"
      className="space-y-3"
      aria-labelledby="own-devices-title"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2
          id="own-devices-title"
          data-ui="section-title"
          className="text-lg font-semibold"
        >
          <Trans>Your devices</Trans>
        </h2>
        <Button
          size="sm"
          intent="gray-outline"
          className="rounded-full"
          leftIcon={<LuCast aria-hidden />}
          onClick={() => openRemote()}
        >
          <Trans>Other devices</Trans>
        </Button>
      </div>
      {query.isError ? (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-3 text-sm text-[--muted]"
        >
          <p>
            <Trans>Couldn't load devices.</Trans>
          </p>
          <Button
            size="sm"
            intent="gray-outline"
            onClick={() => void query.refetch()}
          >
            <Trans>Retry</Trans>
          </Button>
        </div>
      ) : query.isPending || (query.isFetching && !sessions.length) ? (
        <div
          role="status"
          aria-label={t`Loading devices…`}
          className="grid gap-3 md:grid-cols-2"
        >
          <Skeleton className="h-24 rounded-xl" />
          <Skeleton className="h-24 rounded-xl" />
        </div>
      ) : sessions.length ? (
        <ul
          data-ui="own-device-list"
          className="grid min-w-0 grid-cols-1 gap-3 md:grid-cols-2 2xl:grid-cols-3"
        >
          {sessions.map((session) => (
            <SessionCard
              key={session.Id}
              session={session}
              playbackDetails={playbackDetails}
            />
          ))}
        </ul>
      ) : (
        <p className="text-sm text-[--muted]">
          <Trans>No devices found.</Trans>
        </p>
      )}
    </section>
  );
}

function SessionCard({
  session,
  playbackDetails,
}: {
  session: SessionInfoDto;
  playbackDetails: boolean;
}) {
  const { client, user } = useSession();
  const openRemote = useOpenRemoteSheet();
  const own = isCurrentDevice(session, client.deviceId, user.Id);
  const remote = canSendToDevice(session, client.deviceId);
  const item = session.NowPlayingItem;
  const position = Math.max(0, ticksToMs(session.PlayState?.PositionTicks));
  const runtime = ticksToMs(item?.RunTimeTicks);
  const progress = runtime
    ? Math.max(0, Math.min(100, (position / runtime) * 100))
    : 0;
  const paused = !!session.PlayState?.IsPaused;
  const name = session.DeviceName || session.Client || t`Unknown device`;
  const clientLabel = [
    session.Client,
    session.UserId !== user.Id && session.UserName,
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <li
      data-ui="own-device"
      className="min-w-0 space-y-3 rounded-xl border border-white/10 bg-gray-950/60 p-3"
    >
      <div className="flex min-w-0 items-start gap-2">
        <LuMonitorSmartphone
          className="mt-0.5 size-5 shrink-0 text-[--muted]"
          aria-hidden
        />
        <div className="min-w-0 flex-1">
          <p className="break-words font-semibold">{name}</p>
          {clientLabel && (
            <p className="break-words text-xs text-[--muted]">{clientLabel}</p>
          )}
        </div>
        <Badge
          size="sm"
          intent={
            own || session.SupportsRemoteControl
              ? 'primary-solid'
              : 'gray-solid'
          }
        >
          {own
            ? t`This device`
            : session.SupportsRemoteControl
              ? t`Connected`
              : t`Recently active`}
        </Badge>
      </div>
      {item ? (
        <>
          <Anchor
            href={href(itemPath(item))}
            className="flex min-w-0 items-center gap-3 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[--ring]"
          >
            <div className="relative aspect-video w-24 shrink-0 overflow-hidden rounded-lg bg-gray-900 sm:w-28">
              <Artwork
                src={(width) =>
                  landscapeUrls(client, item, { maxWidth: width })
                }
                alt=""
              />
            </div>
            <div className="min-w-0 flex-1 text-sm">
              <p className="break-words font-medium">{itemTitle(item)}</p>
              <p className="break-words text-xs text-[--muted]">
                {itemSubtitle(item)}
              </p>
              <p className="mt-1 text-xs text-[--muted]">
                {session.SupportsRemoteControl || own
                  ? paused
                    ? t`Paused`
                    : t`Playing`
                  : t`Last reported playback`}
              </p>
            </div>
          </Anchor>
          <div className="space-y-1">
            {runtime > 0 && (
              <div
                role="progressbar"
                aria-label={t`Position`}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(progress)}
                className="h-1 overflow-hidden rounded bg-white/10"
              >
                <div
                  className="h-full bg-brand-400"
                  style={{ width: `${progress}%` }}
                />
              </div>
            )}
            <p className="text-xs tabular-nums text-[--muted]">
              {runtime
                ? `${clock(position)} / ${clock(runtime)}`
                : clock(position)}
            </p>
          </div>
        </>
      ) : (
        <p className="text-sm text-[--muted]">
          {playbackDetails ? (
            <Trans>Nothing is playing there.</Trans>
          ) : (
            <Trans>Playback details require a server update.</Trans>
          )}
        </p>
      )}
      {remote && (
        <Button
          size="sm"
          intent="gray-outline"
          className="w-full rounded-full"
          leftIcon={<LuCast aria-hidden />}
          onClick={() => openRemote({ device: session.Id! })}
        >
          <Trans>Remote control</Trans>
        </Button>
      )}
    </li>
  );
}
