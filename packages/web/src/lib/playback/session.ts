import React from 'react';
import { currentHost } from '@/lib/hosts';
import { appBridge } from '@/lib/hosts/shell/bridge';
import { goBack, goBackInApp, navigate, to } from '@/lib/paths';
import { settings } from '@/lib/settings';
import { chosenPlayer } from './player-choice';
import {
  takeVenaryoAutomaticIntent,
  type VenaryoAutomaticIntent,
} from './venaryo-automatic';

/** The title the player plays, which plays on in the mini player while pages open over it. */
export interface Playback {
  itemId: string;
  sourceId: string;
  startMs: number;
  playlist?: string;
}

type SwitchKind =
  | 'manual'
  | 'automatic-first'
  | 'automatic-failover'
  | 'automatic-stall'
  | 'automatic-race';
// A one-use handoff for the exact destination. Keep preferences out of URLs.
interface Rescue {
  viewer: object;
  live?: true;
  preferences: import('./recovery-preferences').RecoveryPreferences;
  paused: boolean;
  automatic: boolean;
  attempted: string[];
  limit: number;
  startupUntil?: number;
  durationMs: number;
}
type Handoff = { rescue: Rescue; startMs: number; playlist?: string };
let selection:
  | {
      kind: SwitchKind;
      itemId: string;
      sourceId: string;
      expires: number;
      channelViewer?: object;
      handoff?: Handoff;
    }
  | undefined;
export function markSelection(
  kind: SwitchKind,
  itemId: string,
  sourceId: string,
  handoff?: Handoff
) {
  selection = {
    kind,
    handoff,
    itemId,
    sourceId,
    expires: performance.now() + 2000,
  };
}

/** Only the user's ordinary channel Play can mark a remembered named route
 * automatic; copied URLs and explicit choices never carry this capability. */
export function markAutomaticChannel(
  itemId: string,
  sourceId: string,
  viewer: object
) {
  selection = {
    kind: 'automatic-first',
    itemId,
    sourceId,
    channelViewer: viewer,
    expires: performance.now() + 2000,
  };
}

/** A link from search, played outside any title. */
export interface LinkPlayback {
  link: string;
  /** Where the link's own name says nothing, as with a file another app opened. */
  name?: string;
  startMs?: number;
  /** Another app's ask, which plays anew even for the same link. */
  request?: string;
}

/** `docked` when it plays in a page's preview, which Back from the player returns to. */
export type Playing = (Playback | LinkPlayback) & {
  mini: boolean;
  docked?: boolean;
  venaryoAutomatic?: VenaryoAutomaticIntent;
  selectionKind?: SwitchKind;
  automaticChannelViewer?: object;
  rescue?: Rescue;
};

let current: Playing | null = null;
/** A channel zapped to in the player keeps the preview Back returns to. */
let zapping = false;
/** What leaving the player's page does, when the player itself chose. */
let leaving: 'keep' | 'stop' | null = null;
const listeners = new Set<() => void>();

function set(next: typeof current) {
  current = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export const usePlayback = () =>
  React.useSyncExternalStore(subscribe, () => current);

export const playbackNow = () => current;

export const titleOf = (
  playing: Playing | null
): Extract<Playing, Playback> | null =>
  playing && 'itemId' in playing ? playing : null;

export const playbackKey = (playing: Playback | LinkPlayback): string =>
  'link' in playing
    ? `link|${playing.link}|${playing.request ?? ''}`
    : `${playing.itemId}|${playing.sourceId}|${playing.playlist ?? ''}`;

const onPlayerPage = () => /^#\/play\/(?!trailer\/)/.test(window.location.hash);

/** Apps that can draw their video small over the page, and the page's own video. */
function framed(): boolean {
  const host = currentHost();
  return host.player ? !!appBridge()?.miniPlayer : !host.play;
}

export const canMinimise = (): boolean => !currentHost().tv && framed();

/** A page's preview, which TVs show too, needs the app's own player. */
export const canPreview = (): boolean =>
  framed() && chosenPlayer().kind === 'app';

/** The player's page opened: what already plays grows back, anything else starts afresh. */
export function openPlayback(next: Playback | LinkPlayback): void {
  const pending = selection;
  selection = undefined;
  const selectionKind =
    pending &&
    'itemId' in next &&
    next.itemId === pending.itemId &&
    next.sourceId === pending.sourceId &&
    pending.expires > performance.now()
      ? pending.kind
      : undefined;
  if (current && playbackKey(current) === playbackKey(next)) {
    takeVenaryoAutomaticIntent({});
    if (current.mini) set({ ...current, mini: false });
    return;
  }
  const venaryoAutomatic = takeVenaryoAutomaticIntent(
    'itemId' in next ? next : {}
  );
  set({
    ...next,
    selectionKind,
    automaticChannelViewer:
      selectionKind === 'automatic-first' &&
      'itemId' in next &&
      !next.playlist &&
      next.startMs === 0
        ? pending?.channelViewer
        : undefined,
    rescue:
      selectionKind &&
      pending?.handoff &&
      'itemId' in next &&
      pending.handoff.startMs === next.startMs &&
      pending.handoff.playlist === next.playlist
        ? pending.handoff.rescue
        : undefined,
    mini: false,
    docked: zapping || undefined,
    venaryoAutomatic,
  });
  zapping = false;
}

/**
 * The player's page closed: a title plays on in the mini player when the
 * player asked to, else after a page opened from it, or after Back where the
 * setting says so.
 */
export function leftPlayback(how: 'back' | 'forward' | 'replace'): void {
  const chosen = leaving;
  leaving = null;
  if (!current) return;
  const keep =
    chosen === 'keep' ||
    (chosen === null && !launched && how === 'back' && !!current.docked) ||
    (chosen === null &&
      canMinimise() &&
      !launched &&
      (how === 'forward' ||
        (how === 'back' && settings.player.back.read() === 'minimise')));
  set(keep ? { ...current, mini: true } : null);
}

/** A player launched outside the page, which has no video for the mini player. */
let launched = false;

export function setLaunched(on: boolean): void {
  launched = on;
}

export function minimisePlayback(fallback: string): void {
  leaving = 'keep';
  goBackInApp(fallback);
}

/** Leaves the player's page and stops, whatever Back does. */
export function stopPlayback(fallback: string): void {
  leaving = 'stop';
  goBack(fallback);
}

export function closePlayback(): void {
  set(null);
}

/** Opens a player's page in place of the one showing, so Back leaves both. */
export function playInPlace(path: string): void {
  navigate(path, { replace: onPlayerPage() });
}

export function expandPlayback(): void {
  if (!current) return;
  if ('link' in current) {
    const { link, name, request } = current;
    navigate(to.link(link, { name, request }));
    return;
  }
  const { itemId, sourceId, startMs, playlist } = current;
  navigate(to.play(itemId, sourceId, startMs, playlist));
}

/** A title the player moves on to lists its versions on its page; in the mini player, it stops. */
export function listVersionsFromPlayer(path: string): void {
  if (onPlayerPage()) navigate(path, { replace: true });
  else closePlayback();
}

/** Plays in the page's preview; the title already there opens full screen. */
export function playDocked(next: Playback, channelViewer?: object): void {
  if (current?.docked && titleOf(current)?.itemId === next.itemId)
    return expandPlayback();
  set({
    ...next,
    mini: true,
    docked: true,
    ...(channelViewer && !next.playlist && next.startMs === 0
      ? {
          selectionKind: 'automatic-first' as const,
          automaticChannelViewer: channelViewer,
        }
      : {}),
  });
}

export function zapTo(next: Playback): void {
  zapping = !!current?.docked && onPlayerPage();
  playOn(next);
}

/** A title the player moves on to: its page shows it, or the mini player plays it on. */
export function playOn(
  next: Playback,
  selectionKind?: SwitchKind,
  rescue?: Rescue
): void {
  if (selectionKind && onPlayerPage())
    markSelection(
      selectionKind,
      next.itemId,
      next.sourceId,
      rescue
        ? { rescue, startMs: Math.round(next.startMs), playlist: next.playlist }
        : undefined
    );
  if (onPlayerPage())
    navigate(to.play(next.itemId, next.sourceId, next.startMs, next.playlist), {
      replace: true,
    });
  else
    set({
      ...next,
      selectionKind,
      rescue,
      mini: true,
      docked: current?.docked,
    });
}
