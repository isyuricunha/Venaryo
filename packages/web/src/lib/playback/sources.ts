import { storedMap } from '@/lib/storage';
import type { PlaybackInfoResponse, SourceInfo } from '@/lib/jellyfin/types';
import {
  rememberResumeEvidence,
  type ResumeEvidence,
} from './persistent-stall';

export interface LastVersion {
  id: string;
  release?: string;
  service?: string;
  timeline?: ResumeEvidence;
}

type RememberedVersion = LastVersion & { unavailable?: true };
const legacy = storedMap<LastVersion | string>(
  'aiostreams-web-last-versions',
  500
);
const scoped = storedMap<RememberedVersion>(
  'aiostreams-web-last-versions-by-viewer',
  500
);
const versionKey = (itemId: string, base: string, userId: string) =>
  JSON.stringify([base, userId, itemId]);

function remembered(
  itemId: string,
  base: string,
  userId: string
): RememberedVersion | undefined {
  const own = scoped.get(versionKey(itemId, base, userId));
  if (own) return own;
  const last = legacy.get(itemId);
  if (typeof last === 'string') return { id: last };
  // Earlier item-only data cannot establish measured evidence for the
  // authenticated viewer or server, even if it happens to contain new fields.
  return last
    ? {
        id: last.id,
        ...(last.release && { release: last.release }),
        ...(last.service && { service: last.service }),
      }
    : undefined;
}

/** The version each viewer last played. Older item-only entries are read-only. */
export const lastVersions = {
  get: remembered,
  set(itemId: string, base: string, userId: string, last: LastVersion) {
    scoped.set(versionKey(itemId, base, userId), last);
  },
  /** Keep the bookmark and offer a choice next time rather than silently substituting. */
  markUnavailable(
    itemId: string,
    base: string,
    userId: string,
    sourceId: string
  ) {
    const current = remembered(itemId, base, userId);
    if (current?.id !== sourceId || current.unavailable) return;
    scoped.set(versionKey(itemId, base, userId), {
      ...current,
      unavailable: true,
    });
  },
};

export const lastVersionOf = (
  source: SourceInfo,
  selectedAudioMeaning?: string
): LastVersion => ({
  id: source.Id!,
  release: source.aiostreams?.release,
  service: source.aiostreams?.service,
  timeline: rememberResumeEvidence(source, selectedAudioMeaning),
});

export function findVersion(
  sources: SourceInfo[],
  last: LastVersion | undefined
): SourceInfo | undefined {
  if (!last) return undefined;
  return (
    sources.find((s) => s.Id === last.id) ??
    (last.release
      ? sources.find(
          (s) =>
            s.aiostreams?.release === last.release &&
            s.aiostreams?.service === last.service
        )
      : undefined)
  );
}

/** Notices from addons carry text only. */
export function isNotice(source: SourceInfo): boolean {
  return source.Type === 'Placeholder';
}

export function playableSources(
  info: PlaybackInfoResponse | undefined
): SourceInfo[] {
  return ((info?.MediaSources ?? []) as SourceInfo[]).filter(
    (s) => !isNotice(s)
  );
}

/** Notices by the version each came after, `null` for those before them all. */
export function placedNotices(
  info: PlaybackInfoResponse | undefined,
  versions: SourceInfo[]
): Map<SourceInfo | null, SourceInfo[]> {
  const placed = new Map<SourceInfo | null, SourceInfo[]>();
  for (const notice of (info?.MediaSources ?? []) as SourceInfo[]) {
    if (!isNotice(notice)) continue;
    const at = notice.aiostreams?.index ?? Infinity;
    const after =
      versions.filter((v) => (v.aiostreams?.index ?? -Infinity) < at).pop() ??
      null;
    placed.set(after, [...(placed.get(after) ?? []), notice]);
  }
  return placed;
}
