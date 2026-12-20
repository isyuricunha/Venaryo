import { PREPARE_FAILURES } from './venaryo-prepare-failure.js';
import type { RelayObservation } from './venaryo-progressive-relay.js';
import type {
  ExactSourceObservation,
  HttpSourcePolicyDetail,
  ExactSourceProbeError,
} from '@aiostreams/core';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';

const CLIENT_REASONS = [
  'native-network',
  'native-decode',
  'native-source-unusable',
  'native-unknown',
  'hls-network',
  'hls-media',
  'hls-other',
  'hls-lease-renewal-failed',
  'mediated-prepare-unavailable',
  ...PREPARE_FAILURES,
] as const;
type ClientReason = (typeof CLIENT_REASONS)[number];

export type PlaybackMode =
  'direct' | 'proxy' | 'remux' | 'transcode' | 'unknown';
export type PlaybackReason =
  | ClientReason
  | 'direct-plan'
  | 'direct-request'
  | 'client-report-unverified'
  | 'mediated-source-unavailable'
  | 'mediated-no-plan'
  | 'mediated-http-not-authorized'
  | 'mediated-http-access-denied'
  | 'mediated-http-missing'
  | 'mediated-http-status'
  | 'mediated-http-timeout'
  | 'mediated-http-transport'
  | 'mediated-http-tls-untrusted'
  | 'mediated-http-tls-expired'
  | 'mediated-http-tls-identity'
  | 'mediated-http-tls-invalid'
  | 'mediated-http-busy'
  | 'mediated-http-invalid-range'
  | 'mediated-http-range-ignored'
  | 'mediated-http-sequential-limit'
  | 'mediated-http-missing-validator'
  | 'mediated-http-changed'
  | 'mediated-http-error-document'
  | 'mediated-http-unsupported-media'
  | 'mediated-source-size-limit'
  | 'mediated-probe-input-limit'
  | 'mediated-probe-timeout'
  | 'mediated-prepare-error'
  | 'mediated-prepare-cancelled'
  | 'no-compatible-source'
  | 'placeholder'
  | 'direct-delivery-error'
  | 'device-compatible-relay'
  | 'device-compatible-remux'
  | 'automatic-remux'
  | 'software-audio'
  | 'software-video'
  | 'software-full';
export type PlaybackResult =
  | RelayObservation
  | 'selected'
  | 'redirected'
  | 'unavailable'
  | 'attempted'
  | 'playlist-ready'
  | 'packaged'
  | 'failed'
  | 'cancelled'
  | 'client-reported-start'
  | 'client-opened'
  | 'client-switch-decision'
  | 'client-recovery-observation'
  | 'client-startup-delayed'
  | 'client-reported-failure'
  | 'client-renderer-fallback';

export type PrepareStage = 'resolve' | 'open' | 'probe' | 'plan';
export type PlanDetail =
  | 'audio-repair-tracks'
  | 'relay-incompatible'
  | 'software-plan-unavailable'
  | 'no-compatible-plan';
export interface PrepareEvidence {
  stage: PrepareStage;
  elapsedMs?: number;
  stageMs?: number;
  resolveMs?: number;
  openMs?: number;
  probeMs?: number;
  policyDetail?: HttpSourcePolicyDetail;
  probeCode?: ExactSourceProbeError['code'];
  planDetail?: PlanDetail;
  observation?: ExactSourceObservation;
  httpStatus?: number;
}

const PREPARE_STAGES = new Set(['resolve', 'open', 'probe', 'plan']);
const POLICY_DETAILS = new Set([
  'invalid-url',
  'unsafe-url',
  'dns-host-mismatch',
  'dns-resolution-failed',
  'dns-nonpublic',
  'dns-family-unavailable',
  'public-scope-invalid',
  'public-origin-excluded',
  'public-port-disallowed',
  'public-address-nonpublic',
  'header-count',
  'header-disallowed',
  'header-duplicate',
  'header-invalid',
  'grant-missing',
  'redirect-disabled',
  'redirect-location-missing',
  'redirect-limit',
  'redirect-origin-disallowed',
  'redirect-downgrade',
  'sequential-not-public',
]);
const PROBE_CODES = new Set([
  'invalid-options',
  'invalid-source',
  'busy',
  'unsupported-media',
  'inconclusive',
  'input-read',
  'input-limit',
  'input-cleanup-timeout',
  'output-limit',
  'backend-unavailable',
  'backend-failed',
  'cancelled',
  'timeout',
]);
const PLAN_DETAILS = new Set([
  'audio-repair-tracks',
  'relay-incompatible',
  'software-plan-unavailable',
  'no-compatible-plan',
]);

// Fixed vocabulary only: FFprobe can report arbitrary metadata strings.
const MEDIA_CONTAINERS = new Set([
  'mp4',
  'mkv',
  'mpegts',
  'webm',
  'avi',
  'mov',
]);
const MEDIA_CODECS = new Set([
  'h264',
  'hevc',
  'av1',
  'vp8',
  'vp9',
  'mpeg2video',
  'aac',
  'ac3',
  'eac3',
  'opus',
  'mp3',
  'flac',
  'dts',
  'truehd',
  'subrip',
  'ass',
  'ssa',
  'mov_text',
  'hdmv_pgs_subtitle',
  'dvd_subtitle',
]);
const MEDIA_PIXELS = new Set([
  'yuv420p',
  'yuv420p10le',
  'yuv422p',
  'yuv444p',
  'nv12',
  'p010le',
]);
const MEDIA_COLORS = new Set([
  'bt709',
  'bt2020',
  'bt2020nc',
  'smpte2084',
  'arib-std-b67',
  'smpte170m',
  'bt470bg',
  'bt470m',
  'iec61966-2-1',
]);
const MEDIA_PROFILES = new Set([
  'Baseline',
  'Constrained Baseline',
  'Main',
  'High',
  'High 10',
  'Main 10',
  'LC',
  'HE-AAC',
  'HE-AACv2',
]);
function known(value: unknown, vocabulary: Set<string>) {
  return value === undefined
    ? 'unknown'
    : typeof value === 'string' && vocabulary.has(value)
      ? value
      : 'other';
}
function integer(value: unknown, min: number, max: number) {
  return typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= min &&
    value <= max
    ? value
    : undefined;
}
function observedMedia(observation?: ExactSourceObservation) {
  if (!observation || !Array.isArray(observation.tracks)) return undefined;
  const tracks = observation.tracks;
  const video = tracks.find((t) => t?.type === 'video');
  const audios = tracks.filter((t) => t?.type === 'audio');
  const subtitles = tracks.filter((t) => t?.type === 'subtitle');
  return {
    container: known(observation.container, MEDIA_CONTAINERS),
    videoCount: Math.min(100, tracks.filter((t) => t?.type === 'video').length),
    audioCount: Math.min(100, audios.length),
    subtitleCount: Math.min(100, subtitles.length),
    otherCount: Math.min(
      100,
      tracks.filter((t) => !['video', 'audio', 'subtitle'].includes(t?.type))
        .length
    ),
    ...(video && {
      video: {
        codec: known(video.codec, MEDIA_CODECS),
        profile: known(video.profile, MEDIA_PROFILES),
        pixelFormat: known(video.pixelFormat, MEDIA_PIXELS),
        width: integer(video.width, 1, 16384),
        height: integer(video.height, 1, 16384),
        level: integer(video.level, 0, 255),
        bitDepth: integer(video.bitDepth, 1, 32),
        transfer: known(video.colorTransfer, MEDIA_COLORS),
        primaries: known(video.colorPrimaries, MEDIA_COLORS),
        space: known(video.colorSpace, MEDIA_COLORS),
        hdrReported: Array.isArray(video.reportedVideoSideData?.hdrMarkers)
          ? video.reportedVideoSideData.hdrMarkers.length > 0
          : undefined,
      },
    }),
    audio: audios.slice(0, 8).map((t) => ({
      codec: known(t.codec, MEDIA_CODECS),
      profile: known(t.profile, MEDIA_PROFILES),
      channels: integer(t.channels, 1, 64),
      default: typeof t.default === 'boolean' ? t.default : undefined,
    })),
    forcedSubtitles: Math.min(
      100,
      subtitles.filter((t) => t.forced === true).length
    ),
    defaultSubtitles: Math.min(
      100,
      subtitles.filter((t) => t.default === true).length
    ),
  };
}

// Explicit projection even for server-owned evidence; do not spread arbitrary
// error properties, headers, messages, URLs or client-supplied values.
function prepareFields(evidence?: PrepareEvidence) {
  if (!evidence || !PREPARE_STAGES.has(evidence.stage)) return {};
  const { stage, policyDetail, probeCode, planDetail, httpStatus } = evidence;
  const media =
    stage === 'plan' ? observedMedia(evidence.observation) : undefined;
  const timings = Object.fromEntries(
    (
      ['elapsedMs', 'stageMs', 'resolveMs', 'openMs', 'probeMs'] as const
    ).flatMap((key) => {
      const value = evidence[key];
      return typeof value === 'number' &&
        Number.isInteger(value) &&
        value >= 0 &&
        value <= 300_000
        ? [[key, value]]
        : [];
    })
  );
  return {
    stage,
    ...timings,
    ...(media && { media }),
    ...(policyDetail && POLICY_DETAILS.has(policyDetail) && { policyDetail }),
    ...(probeCode && PROBE_CODES.has(probeCode) && { probeCode }),
    ...(planDetail && PLAN_DETAILS.has(planDetail) && { planDetail }),
    ...(typeof httpStatus === 'number' &&
      Number.isInteger(httpStatus) &&
      httpStatus >= 400 &&
      httpStatus <= 599 && { httpStatus }),
  };
}

const selectionKinds = [
  'automatic-first',
  'automatic-alternate',
  'manual',
  'resume',
  'named',
  'playlist',
  'unscoped',
  'retry',
  'automatic-failover',
  'automatic-stall',
  'automatic-race',
] as const;
const switchReasons = [
  'advance',
  'disabled',
  'not-eligible',
  'already-started',
  'unowned',
  'lookup-failed',
  'lookup-timeout',
  'no-next-source',
  'source-limit',
  'startup-expired',
  'handoff-rejected',
  'cancelled',
  'retry-same',
  'normal-failover',
] as const;
type SwitchReason = (typeof switchReasons)[number];
type RecoveryPhase = 'opening' | 'playing';
const recoveryOutcomes = [
  'reopen',
  'next',
  'progress',
  'exhausted',
  'cancelled',
] as const;
type RecoveryAction = 'stalled' | (typeof recoveryOutcomes)[number];

function selectionFields(input: unknown) {
  if (!input || typeof input !== 'object') return {};
  const { Kind, Ordinal, Limit, Available, Failover } = input as Record<
    string,
    unknown
  >;
  const selectionKind = selectionKinds.find((k) => k === Kind);
  if (!selectionKind) return {};
  const bounded = (n: unknown, max: number): n is number =>
    typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= max;
  return {
    selectionKind,
    ...(bounded(Limit, 12) &&
      bounded(Ordinal, Limit) && {
        sourceLimit: Limit,
        sourceOrdinal: Ordinal,
      }),
    ...(bounded(Available, 500) && { availableSources: Available }),
    ...(typeof Failover === 'boolean' && { failoverEnabled: Failover }),
  };
}

export interface PlaybackLog {
  selectionKind?: (typeof selectionKinds)[number];
  sourceOrdinal?: number;
  sourceLimit?: number;
  availableSources?: number;
  failoverEnabled?: boolean;
  switchReason?: SwitchReason;
  recoveryPhase?: RecoveryPhase;
  recoveryAction?: RecoveryAction;
  recoveryIncident?: number;
  event: 'playback_attempt';
  attemptId: string;
  source: string | null;
  addon?: string;
  mode: PlaybackMode;
  reason: PlaybackReason;
  result: PlaybackResult;
  workerCode?: string;
  selectionId?: string;
  httpStatus?: number;
  stage?: PrepareStage;
  elapsedMs?: number;
  stageMs?: number;
  resolveMs?: number;
  openMs?: number;
  probeMs?: number;
  policyDetail?: HttpSourcePolicyDetail;
  probeCode?: ExactSourceProbeError['code'];
  planDetail?: PlanDetail;
  media?: ReturnType<typeof observedMedia>;
}

interface SourceRef {
  sourceId: string;
  addon?: string;
}
interface PlanKey {
  owner: string;
  profile: string;
  viewer: string;
  itemId: string;
  session: string;
  sourceId: string;
}
interface HlsLifecycle {
  ready: Promise<unknown>;
  done: Promise<void>;
}
interface PlaybackLogOptions {
  key?: Buffer;
  now?: () => number;
  id?: () => string;
  maxPlans?: number;
  offerTtlMs?: number;
  memoTtlMs: number;
}
const WORKER_CODES = new Set([
  'invalid-options',
  'invalid-input',
  'unsupported-plan',
  'busy',
  'closed',
  'cancelled',
  'input-read',
  'input-cleanup-timeout',
  'input-limit',
  'output-invalid',
  'output-limit',
  'startup-timeout',
  'timeout',
  'backend-unavailable',
  'backend-failed',
  'storage-failed',
  'storage-capacity',
]);

/**
 * Log only fields selected here. Source/add-on identifiers are process-local
 * HMACs: even a private id or a credential as an add-on name cannot be emitted.
 */
export function createPlaybackLogs(
  sink: (record: PlaybackLog) => void,
  {
    key = randomBytes(32),
    now = Date.now,
    id = randomUUID,
    maxPlans = 512,
    offerTtlMs = 5 * 60_000,
    memoTtlMs,
  }: PlaybackLogOptions
) {
  if (
    !Number.isSafeInteger(maxPlans) ||
    maxPlans < 1 ||
    !Number.isSafeInteger(offerTtlMs) ||
    offerTtlMs < 1 ||
    !Number.isSafeInteger(memoTtlMs) ||
    memoTtlMs < 1
  )
    throw new RangeError('Invalid playback log cache limits');
  const digest = (kind: string, ...parts: string[]) =>
    createHmac('sha256', key)
      .update(JSON.stringify([kind, ...parts]))
      .digest('hex');
  const sourceLabel = (id: string) => digest('source', id).slice(0, 16);
  const planKey = (scope: PlanKey) =>
    // The incoming report can be fabricated. Match only a bounded, exact
    // server selection for this signed-in viewer, never log the supplied ids.
    // The owner profile has the native id "", unlike other profiles.
    scope.profile.length <= 1024 &&
    [
      scope.owner,
      scope.viewer,
      scope.itemId,
      scope.session,
      scope.sourceId,
    ].every((v) => v.length > 0 && v.length <= 1024)
      ? digest(
          'plan',
          scope.owner,
          scope.profile,
          scope.viewer,
          scope.itemId,
          scope.session,
          scope.sourceId
        )
      : undefined;
  const emit = (record: PlaybackLog) => {
    try {
      sink(record);
    } catch {
      // A broken diagnostics sink must not alter playback.
    }
  };
  const sourceLabels = (source?: SourceRef) => ({
    source: source?.sourceId ? sourceLabel(source.sourceId) : null,
    ...(source?.addon && { addon: digest('addon', source.addon).slice(0, 16) }),
  });
  function makeAttempt(
    mode: PlaybackMode,
    reason: PlaybackReason,
    labels: ReturnType<typeof sourceLabels>,
    selectionId?: string,
    evidence?: PrepareEvidence,
    selection?: unknown
  ) {
    const base = {
      event: 'playback_attempt' as const,
      attemptId: id(),
      ...(selectionId && { selectionId }),
      ...labels,
      mode,
      reason,
      ...prepareFields(evidence),
      ...selectionFields(selection),
    };
    return {
      id: base.attemptId,
      decision(switchReason: SwitchReason) {
        emit({ ...base, result: 'client-switch-decision', switchReason });
      },
      recovery(
        recoveryPhase: RecoveryPhase,
        recoveryAction: RecoveryAction,
        recoveryIncident: number
      ) {
        emit({
          ...base,
          result: 'client-recovery-observation',
          recoveryPhase,
          recoveryAction,
          recoveryIncident,
        });
      },
      reportFailure(
        reason: ClientReason,
        httpStatus: number | undefined,
        fallback: boolean
      ) {
        emit({
          ...base,
          reason,
          result: fallback
            ? 'client-renderer-fallback'
            : 'client-reported-failure',
          ...(httpStatus !== undefined && { httpStatus }),
        });
      },
      redirect() {
        emit({
          ...base,
          mode: 'direct',
          reason: reason === 'direct-plan' ? reason : 'direct-request',
          result: 'redirected',
        });
      },
      log(result: PlaybackResult, workerCode?: string) {
        emit({
          ...base,
          result,
          ...(workerCode && WORKER_CODES.has(workerCode) && { workerCode }),
        });
      },
      reportStart() {
        // A native memo and source ID can survive an in-browser HLS fallback.
        // Even a preceding direct redirect does not prove what played.
        emit({
          ...base,
          mode: 'unknown',
          reason: 'client-report-unverified',
          result: 'client-reported-start',
        });
      },
    };
  }
  function attempt(
    mode: PlaybackMode,
    reason: PlaybackReason,
    source?: SourceRef,
    evidence?: PrepareEvidence
  ) {
    return makeAttempt(mode, reason, sourceLabels(source), undefined, evidence)
      .log;
  }

  // Match a report only to an exact recent offer or redirect for this viewer.
  // Retain the opaque reference after Stop because the client may reuse a
  // cached PlaybackInfo without ever fetching its external URL here again.
  interface Plan {
    expiresAt: number;
    state: 'offered' | 'active' | 'stopped';
    reported: boolean;
    delivered: boolean;
    labels: ReturnType<typeof sourceLabels>;
    attempt: ReturnType<typeof makeAttempt>;
  }
  const plans = new Map<string, Plan>();
  function keep(k: string, entry: Plan) {
    // Only unconfirmed offers have a short deadline. Active delivery and stop
    // markers follow the memo's sliding validity on verified server activity.
    entry.expiresAt =
      now() +
      (entry.state === 'offered' ? Math.min(offerTtlMs, memoTtlMs) : memoTtlMs);
    plans.delete(k);
    plans.set(k, entry);
  }
  function add(
    k: string,
    labels: Plan['labels'],
    reason: 'direct-plan' | 'direct-request'
  ) {
    const current = now();
    plans.delete(k);
    for (const [stored, value] of plans) {
      if (value.expiresAt <= current) plans.delete(stored);
    }
    if (plans.size >= maxPlans) {
      // Prefer evicting an unconfirmed offer; otherwise evict the least
      // recently renewed entry. All three states share one hard entry cap.
      const first = plans.keys().next();
      if (!first.done) {
        let victim = first.value;
        for (const [stored, value] of plans) {
          if (value.state === 'offered') {
            victim = stored;
            break;
          }
        }
        plans.delete(victim);
      }
    }
    const entry: Plan = {
      expiresAt: current,
      state: reason === 'direct-plan' ? 'offered' : 'active',
      reported: false,
      delivered: false,
      labels,
      attempt: makeAttempt('direct', reason, labels),
    };
    keep(k, entry);
    return entry;
  }
  function lookup(k: string | undefined) {
    if (!k) return;
    const entry = plans.get(k);
    if (!entry) return;
    if (entry.expiresAt <= now()) {
      plans.delete(k);
      return;
    }
    return entry;
  }
  function plan(scope: PlanKey, source: SourceRef) {
    const k = planKey(scope);
    if (!k) return;
    const labels = sourceLabels(source);
    const previous = lookup(k);
    if (
      previous &&
      previous.state !== 'stopped' &&
      previous.labels.source === labels.source
    ) {
      if (previous.state === 'active') keep(k, previous);
      return offer(k, previous.attempt, previous.labels, false);
    }
    const entry = add(k, labels, 'direct-plan');
    entry.attempt.log('selected');
    return offer(k, entry.attempt, entry.labels, false);
  }
  // Independent of the short legacy selection window: the SPA can cache
  // PlaybackInfo for ten minutes. No issued receipt overrides any other.
  const browserTtl = Math.min(memoTtlMs, 15 * 60_000);
  type Offer = {
    key: string;
    until: number;
    prepared: boolean;
    labels: Plan['labels'];
    windowStart: number;
    opened: number;
  };
  type Receipt = {
    key: string;
    until: number;
    prepared: boolean;
    attempt: Plan['attempt'];
    delayed: boolean;
    decided?: boolean;
    done: boolean;
    phase: RecoveryPhase | 'ended' | 'closed';
    incident?: RecoveryPhase;
    incidents: number;
    recoveryUntil?: number;
  };
  const offers = new Map<string, Offer>();
  const receipts = new Map<string, Receipt>();
  function put<T>(map: Map<string, T>, key: string, value: T) {
    map.delete(key);
    const oldest = map.keys().next();
    if (map.size >= maxPlans && !oldest.done) map.delete(oldest.value);
    map.set(key, value);
  }
  function offer(
    k: string,
    attempt: Plan['attempt'],
    labels: Plan['labels'],
    prepared: boolean
  ) {
    const at = now();
    const previous = offers.get(attempt.id);
    put(offers, attempt.id, {
      key: k,
      until: at + browserTtl,
      prepared,
      labels,
      windowStart: previous?.windowStart ?? at,
      opened: previous?.opened ?? 0,
    });
    return attempt.id;
  }
  function preparedOffer(scope: Omit<PlanKey, 'session'>) {
    const SessionId = id();
    const k = planKey({ ...scope, session: SessionId });
    if (!k) return;
    const labels = sourceLabels({ sourceId: scope.sourceId });
    const attempt = makeAttempt('remux', 'automatic-remux', labels);
    attempt.log('selected');
    return { SessionId, OfferId: offer(k, attempt, labels, true) };
  }
  function begin(scope: PlanKey, proof: unknown, selection?: unknown) {
    if (typeof proof !== 'string' || proof.length > 64) return;
    const at = now();
    const grant = offers.get(proof);
    if (!grant || grant.until <= at || grant.key !== planKey(scope)) return;
    if (at - grant.windowStart >= 60_000) {
      grant.opened = 0;
      grant.windowStart = at;
    }
    if (grant.opened >= 8) return;
    grant.opened++;
    const attempt = makeAttempt(
      'unknown',
      'client-report-unverified',
      grant.labels,
      proof,
      undefined,
      selection
    );
    put(receipts, attempt.id, {
      key: grant.key,
      until: at + browserTtl,
      prepared: grant.prepared,
      attempt,
      delayed: false,
      done: false,
      phase: 'opening',
      incidents: 0,
    });
    attempt.log('client-opened');
    return attempt.id;
  }
  function observed(
    scope: PlanKey,
    id: unknown,
    event: unknown,
    reason: unknown,
    status: unknown,
    phase?: unknown,
    incident?: unknown
  ) {
    if (typeof id !== 'string' || id.length > 64) return;
    const receipt = receipts.get(id);
    const at = now();
    const isLifecycle = event === 'recovery' || event === 'closed';
    if (
      !receipt ||
      (isLifecycle
        ? (receipt.recoveryUntil ?? receipt.until)
        : receipt.until) <= at ||
      receipt.key !== planKey(scope)
    )
      return;
    if (event === 'closed') {
      receipt.phase = 'closed';
      receipt.incident = undefined;
      receipt.done = true;
      return;
    }
    if (event === 'recovery') {
      const ordinal = integer(incident, 1, 3);
      if (
        ordinal === undefined ||
        (phase !== 'opening' && phase !== 'playing') ||
        receipt.phase === 'closed'
      )
        return;
      // At most three stalls and one disposition each, per authenticated open.
      // An open/selection or a dispatched source change is not a recovery.
      if (reason === 'stalled') {
        if (
          receipt.phase !== phase ||
          receipt.incident ||
          ordinal !== receipt.incidents + 1
        )
          return;
        receipt.incidents = ordinal;
        receipt.incident = phase;
        receipt.attempt.recovery(phase, 'stalled', ordinal);
      } else {
        if (receipt.incident !== phase || ordinal !== receipt.incidents) return;
        const action = recoveryOutcomes.find((value) => value === reason);
        if (!action || (action === 'progress' && receipt.phase === 'ended'))
          return;
        receipt.incident = undefined;
        receipt.attempt.recovery(phase, action, ordinal);
      }
      return;
    }
    // A decision may follow the terminal report, once per verified receipt.
    if (event === 'switch') {
      const code = switchReasons.find((value) => value === reason);
      if (code && !receipt.decided) {
        receipt.decided = true;
        receipt.attempt.decision(code);
      }
      return;
    }
    if (receipt.done) return;
    if (event === 'delayed') {
      if (!receipt.delayed) receipt.attempt.log('client-startup-delayed');
      receipt.delayed = true;
    } else if (event === 'started') {
      receipt.done = true;
      receipt.phase = 'playing';
      // Starting once extends only the diagnostics window for an existing
      // receipt. It does not renew an offer, session, or media authorization.
      receipt.recoveryUntil = at + Math.min(memoTtlMs, 4 * 60 * 60_000);
      receipt.attempt.reportStart();
    } else {
      const fallback = event === 'fallback' && receipt.prepared;
      if (
        (!fallback && event !== 'failed') ||
        (reason === 'hls-lease-renewal-failed' &&
          receipt.prepared &&
          !fallback) ||
        !CLIENT_REASONS.some((allowed) => allowed === reason)
      )
        return;
      const httpStatus =
        reason === 'hls-network' &&
        typeof status === 'number' &&
        Number.isInteger(status) &&
        status >= 400 &&
        status <= 599
          ? status
          : undefined;
      receipt.done = true;
      receipt.phase = 'ended';
      receipt.attempt.reportFailure(
        reason as ClientReason,
        httpStatus,
        fallback
      );
    }
  }
  function reported(scope: PlanKey) {
    const k = planKey(scope);
    const entry = lookup(k);
    if (!k || !entry || (entry.state === 'active' && entry.reported)) return;
    if (entry.state === 'stopped') {
      // Replays through a cached direct URL are only known by the client report.
      // Give them a new attempt ID, without inventing selection or delivery.
      entry.attempt = makeAttempt(
        'unknown',
        'client-report-unverified',
        entry.labels
      );
      entry.delivered = false;
    }
    entry.state = 'active';
    entry.reported = true;
    keep(k, entry);
    entry.attempt.reportStart();
  }
  function progress(scope: PlanKey) {
    const k = planKey(scope);
    const entry = lookup(k);
    // Progress can renew an active binding, not create or reactivate one.
    if (k && entry?.state === 'active') keep(k, entry);
  }
  function stopped(scope: PlanKey) {
    const k = planKey(scope);
    const entry = lookup(k);
    if (!k || !entry || entry.state === 'stopped') return;
    entry.state = 'stopped';
    keep(k, entry);
  }
  function redirected(
    source: SourceRef,
    placeholder: boolean,
    scope?: PlanKey,
    range = false
  ) {
    const k = scope && !placeholder ? planKey(scope) : undefined;
    const matching = lookup(k);
    const labels = sourceLabels(source);
    const entry =
      matching?.labels.source === labels.source
        ? matching
        : k && !matching
          ? add(k, labels, 'direct-request')
          : undefined;
    if (k && entry) {
      if (entry.state === 'offered') entry.state = 'active';
      keep(k, entry);
      if (entry.state !== 'stopped' && !entry.delivered) {
        entry.delivered = true;
        // On a cached replay the first observed redirect is direct, even
        // though the preceding client report could not assert the transport.
        entry.attempt.redirect();
      }
      return;
    }
    // A byte range without a matched signed selection can be a seek or retry.
    if (!range)
      attempt(
        'direct',
        placeholder ? 'placeholder' : 'direct-request',
        source
      )('redirected');
  }
  function worker<T extends HlsLifecycle>(
    mode: 'remux' | 'transcode',
    reason: PlaybackReason,
    source: SourceRef,
    signal: AbortSignal,
    start: () => T,
    evidence?: PrepareEvidence
  ): T {
    const log = attempt(mode, reason, source, evidence);
    let ended = false;
    const failed = (error: unknown) => {
      if (ended) return;
      ended = true;
      const code =
        error instanceof Error && error.name === 'HlsWorkerError'
          ? (error as { code?: unknown }).code
          : undefined;
      const knownCode =
        typeof code === 'string' && WORKER_CODES.has(code) ? code : undefined;
      // The HTTP layer aborts its grant during cleanup even for backend errors
      // that first rejected ready. A known worker error remains a failure.
      log(
        knownCode === 'cancelled' || (!knownCode && signal.aborted)
          ? 'cancelled'
          : 'failed',
        knownCode
      );
    };
    log('attempted');
    try {
      const job = start();
      void job.ready.then(
        () => {
          if (!ended) log('playlist-ready');
        },
        () => {
          // done is authoritative about termination and drains the worker.
        }
      );
      void job.done.then(() => {
        if (ended) return;
        ended = true;
        log('packaged');
      }, failed);
      return job;
    } catch (error) {
      failed(error);
      throw error;
    }
  }
  return {
    attempt,
    plan,
    preparedOffer,
    begin,
    observed,
    reported,
    progress,
    stopped,
    redirected,
    worker,
  };
}
