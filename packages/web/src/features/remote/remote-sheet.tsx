import React from 'react';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { toast } from 'sonner';
import {
  LuCast,
  LuPause,
  LuPlay,
  LuRotateCcw,
  LuRotateCw,
  LuSkipBack,
  LuSkipForward,
  LuSquare,
} from 'react-icons/lu';
import { Drawer } from '@aiostreams/ui/drawer';
import { Button, IconButton } from '@aiostreams/ui/button';
import { Select } from '@aiostreams/ui/select';
import { Slider } from '@aiostreams/ui/slider';
import { LoadingSpinner } from '@aiostreams/ui/loading-spinner';
import { cn } from '@aiostreams/ui/core/styling';
import { clock, itemSubtitle, itemTitle, ticksToMs } from '@/lib/format';
import { landscapeUrl, posterUrl } from '@/lib/artwork/urls';
import { useRestoreFocus } from '@/lib/input';
import { trackLabel } from '@/lib/playback/controller';
import { itemPath, navigate } from '@/lib/paths';
import { useRemoteDevices } from '@/lib/jellyfin/history';
import {
  boundedRemoteSend,
  deviceSessionScope,
  ownedFollowing,
  type Following,
} from '@/lib/remote/devices';
import { useRemoteControl, type RemotePlaystate } from '@/lib/remote/control';
import type { TrackKind } from '@/lib/remote/tracks';
import { useSession } from '@/lib/jellyfin/session';
import { JellyfinError } from '@/lib/jellyfin/client';
import { storage } from '@/lib/storage';
import type { BaseItemDto, SessionInfoDto } from '@/lib/jellyfin/types';
import { createLive, useLive } from '@/lib/live-value';

interface Opening {
  /** What picking a device plays there. */
  play?: { item: BaseItemDto; startMs: number };
  device?: string;
}

interface PendingSend {
  id: string;
  opening: Opening;
  cancel(): void;
}
interface UnknownSend {
  id: string;
  itemId: string;
  after: number;
}
interface Sheet {
  open: boolean;
  scope: string | null;
  opening: Opening;
  /** The device last sent a title, which the pill follows while it plays, across reloads. */
  following: Following | null;
}

const FOLLOWING_KEY = 'aiostreams-web-remote-following';

const sheet = createLive<Sheet>({
  open: false,
  scope: null,
  opening: {},
  following: storage.get<Sheet['following']>(FOLLOWING_KEY),
});

function setSheet(next: Partial<Sheet>): void {
  if (next.following) storage.set(FOLLOWING_KEY, next.following);
  else if (next.following === null) storage.remove(FOLLOWING_KEY);
  sheet.set({ ...sheet.get(), ...next });
}

function useScope() {
  const { client, user } = useSession();
  return deviceSessionScope(client.base, user.Id, client.deviceId);
}

export function useOpenRemoteSheet() {
  const scope = useScope();
  return (opening: Opening = {}) => setSheet({ open: true, opening, scope });
}

const closeRemote = () => setSheet({ open: false });

const useSheet = () => useLive(sheet);

const OPEN_POLL_MS = 5_000;
const FOLLOW_POLL_MS = 20_000;
/** A device given a title may take this long to start it. */
const STARTING_MS = 60_000;

const GUTTER = 'ps-4 pe-[max(1rem,env(safe-area-inset-right))]';

export function RemoteSheet() {
  const scope = useScope();
  return <RemoteSheetForScope key={scope} scope={scope} />;
}

const EMPTY_OPENING: Opening = {};

function RemoteSheetForScope({ scope }: { scope: string }) {
  const state = useSheet();
  const open = state.scope === scope && state.open;
  const opening = state.scope === scope ? state.opening : EMPTY_OPENING;
  const following = ownedFollowing(state.following, scope);
  const live = React.useRef(false);
  const pendingRef = React.useRef<PendingSend | null>(null);
  React.useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      pendingRef.current?.cancel();
      if (sheet.get().scope === scope)
        setSheet({ open: false, opening: EMPTY_OPENING, scope: null });
    };
  }, [scope]);
  const restoreFocus = useRestoreFocus(open);
  const devices = useRemoteDevices({
    pollMs: open ? OPEN_POLL_MS : following ? FOLLOW_POLL_MS : undefined,
    enabled: open || !!following,
  });
  const control = useRemoteControl();
  const playbackDetails =
    !devices.isError && devices.data?.playbackDetails === true;
  const [device, setDevice] = React.useState<string | null>(null);
  const [pending, setPending] = React.useState<string | null>(null);
  const [unknown, setUnknown] = React.useState<UnknownSend[]>([]);
  const [confirmTarget, setConfirmTarget] = React.useState<string | null>(null);
  const [shown, setShown] = React.useState(opening);
  if (shown !== opening) {
    setShown(opening);
    setDevice(opening.device ?? null);
    setConfirmTarget(null);
  }
  // No stale list or controls after a failed access/connection check.
  const listed = devices.isError ? [] : (devices.data?.sessions ?? []);
  const session = listed.find((s) => s.Id === device);

  // Closing, changing item or losing a target aborts the ongoing request.
  React.useEffect(() => {
    const active = pendingRef.current;
    if (!active) return;
    if (
      !open ||
      active.opening !== opening ||
      devices.isError ||
      (devices.data && !devices.data.sessions.some((s) => s.Id === active.id))
    )
      active.cancel();
  }, [open, opening, devices.data, devices.isError]);

  const clearUnknown = (id: string, itemId: string) =>
    setUnknown((old) =>
      old.filter((entry) => entry.id !== id || entry.itemId !== itemId)
    );

  const pick = async (target: SessionInfoDto, confirmed = false) => {
    const id = target.Id;
    if (!id || pendingRef.current || !listed.some((s) => s.Id === id)) return;
    const play = opening.play;
    if (!play) {
      setDevice(id);
      return;
    }
    const itemId = play.item.Id;
    if (!itemId) return;
    const prior = unknown.find(
      (entry) => entry.id === id && entry.itemId === itemId
    );
    const checkIn = Date.parse(target.LastPlaybackCheckIn ?? '') || 0;
    if (prior) {
      // A newer report of this title is enough to avoid restarting it, but an
      // old report (including any legacy media metadata) is not evidence.
      if (
        playbackDetails &&
        target.NowPlayingItem?.Id === itemId &&
        checkIn > prior.after
      ) {
        clearUnknown(id, itemId);
        setSheet({
          opening: { device: id },
          following: { id, itemId, at: Date.now(), scope },
        });
        return;
      }
      if (!confirmed) {
        setConfirmTarget(id);
        return;
      }
    }
    setConfirmTarget(null);
    const command = boundedRemoteSend((signal) =>
      control.play(id, play.item, { startMs: play.startMs, signal })
    );
    const active: PendingSend = { id, opening, cancel: command.cancel };
    pendingRef.current = active;
    setPending(id);
    try {
      await command.promise;
      const current = sheet.get();
      if (
        !live.current ||
        current.scope !== scope ||
        current.opening !== opening
      )
        return;
      clearUnknown(id, itemId);
      setSheet({
        opening: { device: id },
        following: { id, itemId, at: Date.now(), scope },
      });
    } catch (error) {
      if (!live.current || sheet.get().scope !== scope) return;
      const explicitlyRejected =
        error instanceof JellyfinError &&
        [400, 401, 403, 404, 409, 422].includes(error.status);
      if (explicitlyRejected) {
        // Rejecting a resend does not resolve an earlier lost acknowledgement.
        if (sheet.get().open && sheet.get().opening === opening)
          toast.error(t`The other device could not be reached`);
      } else {
        // Lost acknowledgements are ambiguous. Keep the specific item/target
        // even if the drawer is reopened; never retry automatically.
        setUnknown((old) =>
          old.some((entry) => entry.id === id && entry.itemId === itemId)
            ? old
            : [...old, { id, itemId, after: checkIn }]
        );
      }
      void devices.refetch();
    } finally {
      if (pendingRef.current === active) {
        pendingRef.current = null;
        if (live.current) setPending(null);
      }
    }
  };

  const uncertain =
    opening.play &&
    unknown.some((entry) => entry.itemId === opening.play?.item.Id);
  const confirmDevice = listed.find((target) => target.Id === confirmTarget);

  return (
    <>
      <Drawer
        data-ui="dialog"
        data-name="remote"
        open={open}
        onOpenChange={(next) => !next && closeRemote()}
        onCloseAutoFocus={restoreFocus}
        title={session?.DeviceName || t`Play on another device`}
        side="right"
        size="sm"
        contentClass="flex flex-col gap-0 overflow-hidden p-0"
        headerClass={cn(
          GUTTER,
          'pb-3 pt-[calc(1rem+env(safe-area-inset-top))]'
        )}
        closeClass="end-[max(0.5rem,env(safe-area-inset-right))] top-[calc(0.75rem+env(safe-area-inset-top))]"
      >
        <div
          data-nav-group
          className={cn(
            GUTTER,
            'min-h-0 flex-1 overflow-y-auto pb-[calc(1rem+env(safe-area-inset-bottom))]'
          )}
        >
          {devices.isError ? (
            <div role="alert" className="space-y-3 py-4 text-sm">
              <p>
                <Trans>Couldn't load devices.</Trans>
              </p>
              <Button
                intent="gray-outline"
                className="w-full rounded-full"
                onClick={() => void devices.refetch()}
              >
                <Trans>Retry</Trans>
              </Button>
            </div>
          ) : session ? (
            <Remote
              key={session.Id}
              session={session}
              playbackDetails={playbackDetails}
              starting={
                !!following &&
                following.id === session.Id &&
                following.itemId !== session.NowPlayingItem?.Id &&
                Date.now() - following.at < STARTING_MS
              }
              onDevices={() => setDevice(null)}
            />
          ) : devices.isPending || (devices.isFetching && !listed.length) ? (
            <div role="status" aria-label={t`Loading devices…`}>
              <LoadingSpinner />
            </div>
          ) : (
            <>
              {device && (
                <p role="status" className="py-3 text-sm text-[--muted]">
                  <Trans>This device is no longer connected.</Trans>
                </p>
              )}
              {!!opening.play && (
                <p className="break-words py-2 text-sm text-[--muted]">
                  <Trans>Select a device to play:</Trans>{' '}
                  {itemTitle(opening.play.item)}
                </p>
              )}
              {uncertain && (
                <p
                  role="alert"
                  className="rounded-lg border border-amber-500/40 p-3 text-sm text-[--muted]"
                >
                  <Trans>
                    We couldn't confirm that the command arrived. Check the
                    other device before sending again.
                  </Trans>
                </p>
              )}
              {confirmDevice && (
                <div
                  role="group"
                  className="mt-3 space-y-2 rounded-lg border border-white/10 p-3"
                  aria-label={t`Confirm resend`}
                >
                  <p className="break-words text-sm">
                    <Trans>
                      Sending again may restart playback already received by
                      this device.
                    </Trans>
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      intent="gray-outline"
                      onClick={() => setConfirmTarget(null)}
                    >
                      <Trans>Cancel</Trans>
                    </Button>
                    <Button
                      intent="white"
                      onClick={() => void pick(confirmDevice, true)}
                    >
                      <Trans>Send again</Trans>
                    </Button>
                  </div>
                </div>
              )}
              <Devices
                devices={listed}
                pending={pending}
                onPick={(target) => void pick(target)}
              />
            </>
          )}
        </div>
      </Drawer>
      <FollowingPill
        following={following}
        session={listed.find((s) => s.Id === following?.id)}
        hidden={open}
      />
    </>
  );
}

function Devices({
  devices,
  pending,
  onPick,
}: {
  devices: SessionInfoDto[];
  pending: string | null;
  onPick(device: SessionInfoDto): void;
}) {
  const { user } = useSession();
  if (!devices.length)
    return (
      <p className="py-4 text-sm text-[--muted]">
        <Trans>
          No other device is ready. Open the app on another device signed in
          here, and it shows up.
        </Trans>
      </p>
    );
  return (
    <ul className="space-y-2 py-2">
      {devices.map((device) => {
        const playing = device.NowPlayingItem;
        const detail = [
          device.Client,
          device.UserId !== user.Id && device.UserName,
          playing && itemTitle(playing),
        ]
          .filter(Boolean)
          .join(' · ');
        return (
          <li key={device.Id}>
            <button
              type="button"
              data-ui="remote-device"
              onClick={() => onPick(device)}
              disabled={pending !== null}
              aria-busy={pending === device.Id}
              className="flex w-full items-center gap-3 rounded-xl border border-white/10 p-3 text-start transition-colors hover:bg-white/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[--ring] disabled:opacity-60"
            >
              <LuCast className="size-5 flex-none text-[--muted]" />
              <span className="min-w-0">
                <span className="block truncate text-sm font-semibold">
                  {device.DeviceName}
                </span>
                <span className="block truncate text-xs text-[--muted]">
                  {pending === device.Id ? t`Sending…` : detail || t`Connected`}
                </span>
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** Where the device's player is now, moved on from its last report while it plays. */
function usePosition(session: SessionInfoDto, durationMs: number) {
  const reported = ticksToMs(session.PlayState?.PositionTicks);
  const at = Date.parse(session.LastPlaybackCheckIn ?? '') || Date.now();
  const paused = !session.NowPlayingItem || !!session.PlayState?.IsPaused;
  const [, tick] = React.useState(0);
  React.useEffect(() => {
    if (paused) return;
    const timer = setInterval(() => tick((n) => n + 1), 1_000);
    return () => clearInterval(timer);
  }, [paused]);
  const moved = paused ? 0 : Math.max(0, Date.now() - at);
  return Math.min(reported + moved, durationMs || Infinity);
}

function Remote({
  session,
  starting,
  playbackDetails,
  onDevices,
}: {
  session: SessionInfoDto;
  starting: boolean;
  playbackDetails: boolean;
  onDevices(): void;
}) {
  const { client } = useSession();
  const control = useRemoteControl();
  const item = session.NowPlayingItem;
  const id = session.Id!;
  const durationMs = ticksToMs(item?.RunTimeTicks);
  const position = usePosition(session, durationMs);
  const [seeking, setSeeking] = React.useState<number | null>(null);
  const paused = !!session.PlayState?.IsPaused;
  const commands = session.SupportedCommands ?? [];
  const send = (command: RemotePlaystate, seekMs?: number) =>
    void control
      .playstate(id, command, seekMs)
      .catch(() => toast.error(t`The other device could not be reached`));
  const setTrack = (kind: TrackKind, index: string) =>
    void control
      .track(id, kind, Number(index))
      .catch(() => toast.error(t`The other device could not be reached`));

  if (!playbackDetails || !item || starting)
    return (
      <div className="space-y-4 py-4">
        <p className="text-sm text-[--muted]">
          {!playbackDetails ? (
            <Trans>Playback details require a server update.</Trans>
          ) : starting ? (
            <Trans>Starting…</Trans>
          ) : (
            <Trans>Nothing is playing there.</Trans>
          )}
        </p>
        <Button
          intent="gray-outline"
          className="w-full rounded-full"
          onClick={onDevices}
        >
          <Trans>Other devices</Trans>
        </Button>
      </div>
    );

  const streams = item.MediaStreams ?? [];
  const audio = streams.filter((s) => s.Type === 'Audio');
  const subtitles = streams.filter((s) => s.Type === 'Subtitle');
  const art =
    landscapeUrl(client, item, { maxWidth: 640 }) ??
    posterUrl(client, item, { maxWidth: 320 });
  const shownMs = seeking ?? position;
  return (
    <div data-ui="remote" className="space-y-5 py-2">
      <button
        type="button"
        data-ui="remote-title"
        onClick={() => {
          closeRemote();
          navigate(itemPath(item));
        }}
        className="block w-full space-y-3 rounded-xl text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[--ring]"
      >
        {art && (
          <img
            src={art}
            alt=""
            className="aspect-video w-full rounded-xl bg-gray-900 object-cover"
          />
        )}
        <span className="block min-w-0">
          <span className="block truncate font-semibold">
            {itemTitle(item)}
          </span>
          <span className="block truncate text-sm text-[--muted]">
            {itemSubtitle(item)}
          </span>
        </span>
      </button>
      {session.SupportsMediaControl && (
        <>
          {durationMs > 0 && (
            <div className="space-y-1">
              <Slider
                aria-label={t`Position`}
                min={0}
                max={durationMs}
                step={1_000}
                value={[shownMs]}
                onValueChange={([v]) => setSeeking(v)}
                onValueCommit={([v]) => {
                  setSeeking(null);
                  send('Seek', v);
                }}
              />
              <div className="flex justify-between text-xs tabular-nums text-[--muted]">
                <span>{clock(shownMs)}</span>
                <span>{clock(durationMs)}</span>
              </div>
            </div>
          )}
          <div className="flex items-center justify-center gap-2">
            <IconButton
              intent="gray-subtle"
              className="rounded-full"
              icon={<LuSkipBack />}
              aria-label={t`Previous`}
              onClick={() => send('PreviousTrack')}
            />
            <IconButton
              intent="gray-subtle"
              className="rounded-full"
              icon={<LuRotateCcw />}
              aria-label={t`Rewind`}
              onClick={() => send('Rewind')}
            />
            <IconButton
              intent="white"
              size="lg"
              className="rounded-full"
              icon={paused ? <LuPlay /> : <LuPause />}
              aria-label={paused ? t`Play` : t`Pause`}
              onClick={() => send(paused ? 'Unpause' : 'Pause')}
            />
            <IconButton
              intent="gray-subtle"
              className="rounded-full"
              icon={<LuRotateCw />}
              aria-label={t`Fast forward`}
              onClick={() => send('FastForward')}
            />
            <IconButton
              intent="gray-subtle"
              className="rounded-full"
              icon={<LuSkipForward />}
              aria-label={t`Next`}
              onClick={() => send('NextTrack')}
            />
          </div>
          <Button
            intent="gray-outline"
            className="w-full rounded-full"
            leftIcon={<LuSquare />}
            onClick={() => send('Stop')}
          >
            <Trans>Stop</Trans>
          </Button>
        </>
      )}
      {audio.length > 1 && commands.includes('SetAudioStreamIndex') && (
        <Select
          label={t`Audio`}
          options={audio.map((s, i) => ({
            value: String(s.Index),
            label: trackLabel(s, i + 1),
          }))}
          value={String(session.PlayState?.AudioStreamIndex ?? '')}
          onValueChange={(v) => setTrack('audio', v)}
        />
      )}
      {subtitles.length > 0 && commands.includes('SetSubtitleStreamIndex') && (
        <Select
          label={t`Subtitles`}
          options={[
            { value: '-1', label: t`Off` },
            ...subtitles.map((s, i) => ({
              value: String(s.Index),
              label: trackLabel(s, i + 1),
            })),
          ]}
          value={String(session.PlayState?.SubtitleStreamIndex ?? '')}
          onValueChange={(v) => setTrack('subtitle', v)}
        />
      )}
      <Button
        intent="gray-subtle"
        className="w-full rounded-full"
        onClick={onDevices}
      >
        <Trans>Other devices</Trans>
      </Button>
    </div>
  );
}

/** While a device given a title plays it, a way back to its remote. */
function FollowingPill({
  session,
  hidden,
  following,
}: {
  session: SessionInfoDto | undefined;
  hidden: boolean;
  following: Following | null;
}) {
  const openRemote = useOpenRemoteSheet();
  const playing =
    !!following && session?.NowPlayingItem?.Id === following.itemId;
  React.useEffect(() => {
    if (!following || playing) return;
    const left = following.at + STARTING_MS - Date.now();
    const stop = () => {
      if (sheet.get().following === following) setSheet({ following: null });
    };
    if (left <= 0) return stop();
    const timer = setTimeout(stop, left);
    return () => clearTimeout(timer);
  }, [following, playing]);
  if (!session || !playing || hidden) return null;
  const name = session.DeviceName ?? '';
  return (
    <button
      type="button"
      data-ui="remote-pill"
      onClick={() => openRemote({ device: session.Id! })}
      className="fixed inset-x-0 bottom-[max(1rem,calc(var(--nav-bar)+var(--mini-bar,0px)+0.5rem))] z-[90] mx-auto flex w-fit max-w-[calc(100%-2rem)] items-center gap-2 rounded-full border border-white/10 bg-gray-950/90 px-4 py-2 text-sm shadow-lg backdrop-blur duration-300 animate-in fade-in-0"
    >
      <LuCast className="flex-none" />
      <span className="truncate">
        <Trans>Playing on {name}</Trans>
      </span>
    </button>
  );
}
