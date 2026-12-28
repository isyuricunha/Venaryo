import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import type { SourceInfo } from '../jellyfin/types.js';

/** Classify a descriptor already returned for this authenticated item. A
 * candidate's ID is all we hand off: the normal player still fetches the
 * named descriptor and selects its transport. Never synthesize a media URL. */
export function browserRecoveryDescriptor(source: SourceInfo): boolean {
  if (
    !source.Id ||
    source.Type === 'Placeholder' ||
    source.IsInfiniteStream ||
    source.RequiresOpening ||
    source.aiostreams?.ytId ||
    source.aiostreams?.torrent ||
    source.aiostreams?.usenet ||
    source.aiostreams?.externalUrl ||
    Object.keys(source.RequiredHttpHeaders ?? {}).length > 0
  )
    return false;
  // Only the server's opaque projection can enter mandatory preparation.
  if (source.VenaryoRequiresMediation)
    return (
      source.aiostreams?.id === source.Id &&
      !source.Path &&
      source.SupportsDirectPlay === false
    );
  if (source.IsRemote !== true) return false;
  if (source.SupportsDirectPlay === true) {
    try {
      const path = new URL(source.Path ?? '');
      return (
        (path.protocol === 'http:' || path.protocol === 'https:') &&
        !path.username &&
        !path.password
      );
    } catch {
      return false;
    }
  }
  return (
    source.SupportsTranscoding === true &&
    source.SupportsDirectPlay === false &&
    !!source.TranscodingUrl?.startsWith('/') &&
    !source.TranscodingUrl.startsWith('//') &&
    !source.TranscodingUrl.includes('\\')
  );
}

/** Store only a measured duration and fixed-size track role hashes. No media
 * locators, credentials, filenames or provider text enter remembered evidence. */
export interface ResumeEvidence {
  readonly durationMs: number;
  readonly roles: readonly string[];
}

function roleHashes(source: SourceInfo): string[] {
  return (source.MediaStreams ?? [])
    .filter((track) => track.Type === 'Audio' || track.Type === 'Subtitle')
    .map((track) =>
      bytesToHex(
        sha256(
          utf8ToBytes(
            JSON.stringify([
              track.Type,
              track.Language?.trim().toLowerCase(),
              track.Title?.trim().toLowerCase(),
              !!track.IsForced,
              !!track.IsHearingImpaired,
            ])
          )
        )
      )
    );
}

export function rememberResumeEvidence(
  source: SourceInfo
): ResumeEvidence | undefined {
  const durationMs = (source.RunTimeTicks ?? NaN) / 10_000;
  if (
    source.VenaryoSourceRuntimeVerified !== true ||
    !browserRecoveryDescriptor(source) ||
    !Number.isFinite(durationMs) ||
    durationMs <= 0
  )
    return;
  const roles = roleHashes(source);
  // Without measured track facts a later source may silently change the audio
  // or accessibility role. A legacy/unknown bookmark retains the choices UI.
  if (!roles.length || roles.length > 128) return;
  return { durationMs, roles };
}

export function matchesResumeEvidence(
  source: SourceInfo,
  evidence: ResumeEvidence,
  positionMs: number
): boolean {
  // Remembered evidence may originate in an older or malformed localStorage.
  if (
    !Number.isFinite(evidence.durationMs) ||
    !Number.isFinite(positionMs) ||
    positionMs <= 0 ||
    evidence.durationMs - positionMs <= 1000 ||
    !Array.isArray(evidence.roles) ||
    !evidence.roles.length ||
    evidence.roles.length > 128 ||
    !evidence.roles.every(
      (role) => typeof role === 'string' && /^[a-f0-9]{64}$/.test(role)
    )
  )
    return false;
  const current = rememberResumeEvidence(source);
  if (
    !current ||
    !browserRecoveryDescriptor(source) ||
    Math.abs(current.durationMs - evidence.durationMs) > 2000 ||
    current.durationMs - positionMs <= 1000
  )
    return false;
  const roles = [...current.roles];
  for (const expected of evidence.roles) {
    const index = roles.indexOf(expected);
    if (index < 0) return false;
    roles.splice(index, 1);
  }
  return true;
}

export function persistentStallCandidate(
  ordered: readonly SourceInfo[],
  prior: SourceInfo,
  positionMs: number,
  durationMs: number,
  /** Present only for an authenticated automatic action which captured ranks. */
  ranked?: readonly SourceInfo[]
): SourceInfo | undefined {
  if (!prior.Id || !Number.isFinite(positionMs) || positionMs < 0) return;
  // At the first frame there is no position or track selection to carry.
  // For a nonzero seek, require affirmative finite-timeline evidence.
  const resume = positionMs > 0;
  if (
    resume &&
    (!Number.isFinite(durationMs) || durationMs - positionMs <= 1000)
  )
    return;
  const at = ordered.findIndex((source) => source.Id === prior.Id);
  const unique = (id: SourceInfo['Id']) =>
    ordered.filter((source) => source.Id === id).length === 1;
  if ((at < 0 && !ranked) || (at >= 0 && !unique(prior.Id))) return;
  // Prepared playback descriptors may intentionally contain no locator.
  // Use only the same ID from the scoped, freshly enumerated source set.
  const from = at >= 0 ? ordered[at] : prior;
  if (!browserRecoveryDescriptor(from)) return;
  const provenRuntime = (entry: SourceInfo) => {
    const value = (entry.RunTimeTicks ?? NaN) / 10_000;
    return (
      entry.VenaryoSourceRuntimeVerified === true &&
      Number.isFinite(value) &&
      value > 0 &&
      Math.abs(value - durationMs) <= 2000 &&
      value - positionMs > 1000
    );
  };
  // A positively measured changed cut overrides evidence from the previous lookup.
  if (
    resume &&
    !provenRuntime(from.VenaryoSourceRuntimeVerified === true ? from : prior)
  )
    return;
  const roles = (source: SourceInfo) =>
    (source.MediaStreams ?? [])
      .filter((track) => track.Type === 'Audio' || track.Type === 'Subtitle')
      .map((track) =>
        JSON.stringify([
          track.Type,
          track.Language?.trim().toLowerCase(),
          track.Title?.trim().toLowerCase(),
          !!track.IsForced,
          !!track.IsHearingImpaired,
        ])
      );
  const expected = roles(from);
  return (ranked ?? ordered.slice(at + 1)).find((source) => {
    if (
      !source.Id ||
      source.Id === prior.Id ||
      !unique(source.Id) ||
      !ordered.includes(source) ||
      !browserRecoveryDescriptor(source) ||
      (source.Path && from.Path && source.Path === from.Path)
    )
      return false;
    if (!resume) return true;
    if (!provenRuntime(source)) return false;
    // Do not confuse codec/container changes, track reordering, or extra
    // tracks with a different language or accessibility role.
    const available = roles(source);
    for (const role of expected) {
      const i = available.indexOf(role);
      if (i === -1) return false;
      available.splice(i, 1);
    }
    return true;
  });
}

/** A recovery handoff is not an ordinary named bookmark. Revalidate the exact
 * descriptor from the authorization-scoped named response before any start.
 * A rotating locator for the same ID is allowed; a different cut is not. */
export function exactRecoverySource(
  supplied: readonly SourceInfo[],
  id: string,
  startMs: number,
  durationMs: number,
  live: boolean
): SourceInfo | undefined {
  const exact = supplied.filter((source) => source.Id === id);
  if (!id || exact.length !== 1 || !Number.isFinite(startMs) || startMs < 0)
    return;
  const source = exact[0];
  if (source.Type === 'Placeholder' || !!source.IsInfiniteStream !== live)
    return;
  if (live) return startMs === 0 ? source : undefined;
  if (!browserRecoveryDescriptor(source)) return;
  if (startMs > 0) {
    const observed = (source.RunTimeTicks ?? NaN) / 10000;
    if (
      source.VenaryoSourceRuntimeVerified !== true ||
      !Number.isFinite(observed) ||
      !Number.isFinite(durationMs) ||
      durationMs <= 0 ||
      Math.abs(observed - durationMs) > 2000 ||
      observed - startMs <= 1000
    )
      return;
  }
  return source;
}

/** Existing live channels elect only a distinct, later live version of the same item.
 * Absence of the current ID is not permission to wrap around to the first entry. */
export function nextLiveCandidate(
  ordered: readonly SourceInfo[],
  currentId: string,
  attempted: readonly string[]
) {
  const at = ordered.findIndex((s) => s.Id === currentId);
  const unique = (id: string) =>
    ordered.filter((s) => s.Id === id).length === 1;
  if (at < 0 || !unique(currentId)) return;
  return ordered
    .slice(at + 1)
    .find(
      (s) =>
        s.Id &&
        unique(s.Id) &&
        s.IsInfiniteStream === true &&
        s.Type !== 'Placeholder' &&
        !attempted.includes(s.Id)
    );
}

/** Recheck ownership after a shared lookup. Do not cancel other consumers of
 * the same query or apply its late result to another playback action. */
export async function scopedVersionLookup<T>(
  stillOwns: () => boolean,
  lookup: () => Promise<T | undefined>,
  accept: (result: T) => boolean,
  signal?: AbortSignal,
  timeoutMs = 12_000
): Promise<boolean> {
  if (signal?.aborted || !stillOwns()) return false;
  let stop!: () => void;
  const stopped = new Promise<undefined>((resolve) => {
    stop = () => resolve(undefined);
  });
  const timer = setTimeout(stop, timeoutMs);
  signal?.addEventListener('abort', stop, { once: true });
  try {
    const result = await Promise.race([
      stopped,
      lookup().catch(() => undefined),
    ]);
    return result !== undefined && !signal?.aborted && stillOwns()
      ? accept(result)
      : false;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
  }
}
