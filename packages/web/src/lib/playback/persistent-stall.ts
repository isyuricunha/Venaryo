import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import type { SourceInfo } from '../jellyfin/types.js';
import {
  normalizedTrackRole,
  recoveryTrackMeaning,
} from './recovery-preferences.js';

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
  /** Absent in older, exact-spelling role hashes. */
  readonly roleVersion?: 2;
  readonly durationMs: number;
  readonly roles: readonly string[];
  readonly audioRoles: readonly string[];
  /** Present only when the running player identified its selected audio. */
  readonly selectedAudioRole?: string;
}

type SourceTrack = NonNullable<SourceInfo['MediaStreams']>[number];
type RoleVersion = 1 | 2;

function roleVersion(evidence: ResumeEvidence): RoleVersion | undefined {
  return evidence.roleVersion === undefined
    ? 1
    : evidence.roleVersion === 2
      ? 2
      : undefined;
}

function sourceRole(track: SourceTrack) {
  // Jellyfin's stream descriptor has no visual-impaired flag. Do not mistake
  // a positive engine-only accessibility flag for equivalence.
  return normalizedTrackRole(
    track.Language,
    track.Title,
    track.IsForced,
    track.IsHearingImpaired
  );
}

function roleHash(track: SourceTrack, version: RoleVersion): string {
  const role =
    version === 1
      ? [
          track.Language?.trim().toLowerCase(),
          track.Title?.trim().toLowerCase(),
          !!track.IsForced,
          !!track.IsHearingImpaired,
        ]
      : sourceRole(track);
  return bytesToHex(sha256(utf8ToBytes(JSON.stringify([track.Type, ...role]))));
}

function audioTracks(source: SourceInfo) {
  return (source.MediaStreams ?? []).filter((track) => track.Type === 'Audio');
}

function knownAudioRoles(source: SourceInfo, version: RoleVersion) {
  const audio = audioTracks(source);
  const known = audio.filter((track) => {
    const [lang] = sourceRole(track);
    // Undefined/multiple/unspecified language codes are not a positive match.
    return (
      !!lang &&
      /^[a-z]{2,3}(?:[-_][a-z]{2,8})?$/.test(lang) &&
      !['und', 'mul', 'mis', 'zxx', 'unk'].includes(lang.split(/[-_]/)[0])
    );
  });
  if (!known.length || known.length !== audio.length) return;
  return known.map((track) => roleHash(track, version));
}

function invariantAudioRole(roles: readonly string[] | undefined) {
  return roles?.length && roles.every((role) => role === roles[0])
    ? roles[0]
    : undefined;
}

/** Match the actual engine selection's semantic identity, not its ordinal or
 * the advertised default. An engine may omit this information entirely. */
function selectedAudioRole(
  source: SourceInfo,
  meaning: string | undefined,
  version: RoleVersion
) {
  if (!meaning) return;
  const matching = audioTracks(source).filter(
    (track) =>
      recoveryTrackMeaning(
        track.Language,
        track.Title,
        track.IsForced,
        track.IsHearingImpaired
      ) === meaning
  );
  return invariantAudioRole(matching.map((track) => roleHash(track, version)));
}

/** Prefer evidence from the actual opened source. A refreshed descriptor for
 * the same exact ID may establish duration, but cannot invent its audio facts. */
export function rememberResumeEvidence(
  source: SourceInfo,
  selectedMeaning?: string,
  measured: SourceInfo = source
): ResumeEvidence | undefined {
  return measuredResumeEvidence(source, selectedMeaning, measured, 2);
}

function measuredResumeEvidence(
  source: SourceInfo,
  selectedMeaning: string | undefined,
  measured: SourceInfo,
  version: RoleVersion
): ResumeEvidence | undefined {
  const durationMs = (measured.RunTimeTicks ?? NaN) / 10_000;
  const audioRoles = knownAudioRoles(source, version);
  const measuredAudio = knownAudioRoles(measured, version);
  const selected = selectedMeaning
    ? selectedAudioRole(source, selectedMeaning, version)
    : invariantAudioRole(audioRoles);
  if (
    !audioRoles ||
    !measuredAudio ||
    !selected ||
    !audioRoles.includes(selected) ||
    !measuredAudio.includes(selected) ||
    !source.Id ||
    source.Id !== measured.Id ||
    measured.VenaryoSourceRuntimeVerified !== true ||
    !browserRecoveryDescriptor(source) ||
    !browserRecoveryDescriptor(measured) ||
    !Number.isFinite(durationMs) ||
    durationMs <= 0
  )
    return;
  const tracks = (source.MediaStreams ?? []).filter(
    (track) => track.Type === 'Audio' || track.Type === 'Subtitle'
  );
  if (tracks.length > 128) return;
  return {
    ...(version === 2 && { roleVersion: 2 as const }),
    durationMs,
    roles: tracks.map((track) => roleHash(track, version)),
    audioRoles,
    ...(selectedMeaning && { selectedAudioRole: selected }),
  };
}

function evidenceAudioRole(evidence: ResumeEvidence) {
  if (!roleVersion(evidence) || !validRoleHashes(evidence.audioRoles)) return;
  return evidence.selectedAudioRole === undefined
    ? invariantAudioRole(evidence.audioRoles)
    : evidence.audioRoles.includes(evidence.selectedAudioRole)
      ? evidence.selectedAudioRole
      : undefined;
}

export function matchesResumeEvidence(
  source: SourceInfo,
  evidence: ResumeEvidence,
  positionMs: number
): boolean {
  // Earlier scoped entries can establish audio equivalence only when every
  // possible prior selection has the same role. Mixed-language legacy entries
  // cannot tell which track really played.
  const version = roleVersion(evidence);
  const selected = evidenceAudioRole(evidence);
  if (
    !version ||
    !selected ||
    !Number.isFinite(evidence.durationMs) ||
    !Number.isFinite(positionMs) ||
    positionMs <= 0 ||
    evidence.durationMs - positionMs <= 1000 ||
    !validRoleHashes(evidence.roles) ||
    !includesRoles(evidence.roles, evidence.audioRoles)
  )
    return false;
  // Old entries can still match their exact original spelling. They cannot
  // claim normalized equivalence that their pre-version hash did not encode.
  const current = measuredResumeEvidence(source, undefined, source, version);
  if (
    !current ||
    invariantAudioRole(current.audioRoles) !== selected ||
    Math.abs(current.durationMs - evidence.durationMs) > 2000 ||
    current.durationMs - positionMs <= 1000
  )
    return false;
  // The browser can start the default/first decodable track before it exposes
  // selectable tracks. A second, different audio role is not safe merely
  // because the selected role also exists. Unselected old audio roles need
  // not be present; the actual selected audio and subtitle roles must remain.
  const remaining = [...evidence.roles];
  for (const role of evidence.audioRoles)
    remaining.splice(remaining.indexOf(role), 1);
  return includesRoles(current.roles, [...remaining, selected]);
}

function validRoleHashes(roles: readonly string[]) {
  return (
    Array.isArray(roles) &&
    roles.length > 0 &&
    roles.length <= 128 &&
    roles.every(
      (role) => typeof role === 'string' && /^[a-f0-9]{64}$/.test(role)
    )
  );
}

function includesRoles(actual: readonly string[], expected: readonly string[]) {
  const remaining = [...actual];
  for (const role of expected) {
    const index = remaining.indexOf(role);
    if (index < 0) return false;
    remaining.splice(index, 1);
  }
  return true;
}

export function persistentStallCandidate(
  ordered: readonly SourceInfo[],
  prior: SourceInfo,
  positionMs: number,
  durationMs: number,
  /** Present only for an authenticated automatic action which captured ranks. */
  ranked?: readonly SourceInfo[],
  evidence?: ResumeEvidence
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
  const measured = from.VenaryoSourceRuntimeVerified === true ? from : prior;
  const proof = evidence ?? rememberResumeEvidence(prior, undefined, measured);
  const version = proof && roleVersion(proof);
  const selected = proof && evidenceAudioRole(proof);
  if (
    resume &&
    (!proof ||
      !version ||
      !selected ||
      !provenRuntime(measured) ||
      !knownAudioRoles(prior, version)?.includes(selected) ||
      !knownAudioRoles(from, version)?.includes(selected))
  )
    return;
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
    return (
      !!proof &&
      provenRuntime(source) &&
      matchesResumeEvidence(source, proof, positionMs)
    );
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
  lookup: (current: () => boolean) => Promise<T | undefined>,
  accept: (result: T) => boolean,
  signal?: AbortSignal,
  timeoutMs = 12_000
): Promise<boolean> {
  if (signal?.aborted || !stillOwns()) return false;
  let active = true;
  const current = () => active && !signal?.aborted && stillOwns();
  let stop!: () => void;
  const stopped = new Promise<undefined>((resolve) => {
    stop = () => {
      active = false;
      resolve(undefined);
    };
  });
  const timer = setTimeout(stop, timeoutMs);
  signal?.addEventListener('abort', stop, { once: true });
  try {
    const result = await Promise.race([
      stopped,
      lookup(current).catch(() => undefined),
    ]);
    return result !== undefined && current() ? accept(result) : false;
  } finally {
    active = false;
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
  }
}
