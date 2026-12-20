// Do not send browser error messages, media addresses or provider headers.
export interface StartupDiagnostic {
  reason:
    | 'native-network'
    | 'native-decode'
    | 'native-source-unusable'
    | 'native-unknown'
    | 'hls-network'
    | 'hls-media'
    | 'hls-other'
    | 'hls-lease-renewal-failed'
    | 'mediated-prepare-unavailable'
    | 'mediated-source-gone'
    | 'mediated-source-refused'
    | 'mediated-source-invalid'
    | 'mediated-probe-timeout'
    | 'mediated-prepare-busy'
    | 'mediated-no-plan'
    | 'mediated-prepare-transient';
  httpStatus?: number;
}

export function nativeDiagnostic(code?: number): StartupDiagnostic | undefined {
  if (code === 1) return; // MEDIA_ERR_ABORTED is a cancellation.
  return {
    reason:
      code === 2
        ? 'native-network'
        : code === 3
          ? 'native-decode'
          : code === 4
            ? 'native-source-unusable'
            : 'native-unknown',
  };
}

export function hlsDiagnostic(type: string, code?: number): StartupDiagnostic {
  if (type === 'networkError')
    return {
      reason: 'hls-network',
      ...(typeof code === 'number' &&
        Number.isInteger(code) &&
        code >= 400 &&
        code <= 599 && { httpStatus: code }),
    };
  return { reason: type === 'mediaError' ? 'hls-media' : 'hls-other' };
}

// No automatic recovery is initiated by this clock. Genuine errors follow the usual engine path.
export function startupDeadline(onDelay: () => void, ms = 30_000) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let finished = false;
  const pause = () => {
    clearTimeout(timer);
    timer = undefined;
  };
  return {
    arm() {
      if (!finished && timer === undefined)
        timer = setTimeout(() => {
          finished = true;
          timer = undefined;
          onDelay();
        }, ms);
    },
    pause,
    close() {
      finished = true;
      pause();
    },
  };
}

export type SelectionKind =
  | 'automatic-first'
  | 'automatic-alternate'
  | 'manual'
  | 'resume'
  | 'named'
  | 'playlist'
  | 'unscoped'
  | 'retry'
  | 'automatic-failover'
  | 'automatic-stall'
  | 'automatic-race';
export type SwitchReason =
  | 'advance'
  | 'disabled'
  | 'not-eligible'
  | 'already-started'
  | 'unowned'
  | 'lookup-failed'
  | 'lookup-timeout'
  | 'no-next-source'
  | 'source-limit'
  | 'startup-expired'
  | 'handoff-rejected'
  | 'cancelled'
  | 'retry-same'
  | 'normal-failover';
export interface SelectionReport {
  Kind: SelectionKind;
  Ordinal?: number;
  Limit?: number;
  Available?: number;
  Failover: boolean;
}

interface ReportScope {
  ItemId: string;
  MediaSourceId: string;
  PlaySessionId: string;
}
type Send = (
  path: string,
  body: object,
  signal: AbortSignal
) => Promise<{ AttemptId?: string } | undefined>;

type RecoveryPhase = 'opening' | 'playing';
type RecoveryOutcome =
  'reopen' | 'next' | 'progress' | 'exhausted' | 'cancelled';
const recoveryOutcomes: readonly RecoveryOutcome[] = [
  'reopen',
  'next',
  'progress',
  'exhausted',
  'cancelled',
];

export function beginStartupReport(
  send: Send,
  scope: ReportScope,
  offer: string,
  selection?: SelectionReport
) {
  const post = async (path: string, fields: object) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      return await send(path, { ...scope, ...fields }, controller.signal);
    } catch {
      // Optional diagnostics do not alter playback or connectivity.
    } finally {
      clearTimeout(timer);
    }
  };
  const receipt = post('/Sessions/Playing/Attempt', {
    OfferId: offer,
    ...(selection && { Selection: selection }),
  }).then((result) => result?.AttemptId);
  let tail = receipt.then(() => {});
  let warned = false,
    done = false,
    started = false,
    closed = false,
    incidents = 0;
  let incident: RecoveryPhase | undefined;
  const enqueue = (fields: object) => {
    tail = tail.then(async () => {
      const AttemptId = await receipt;
      if (AttemptId)
        await post('/Sessions/Playing/Observation', { AttemptId, ...fields });
    });
  };
  const observe = (
    event: 'delayed' | 'started' | 'closed' | 'failed' | 'fallback',
    diagnosis?: StartupDiagnostic
  ) => {
    if (closed) return;
    if (event === 'closed') {
      closed = true;
      incident = undefined;
    } else if (done || (event === 'delayed' && warned)) return;
    if (event === 'delayed') warned = true;
    else done = true;
    if (event === 'started') started = true;
    enqueue({
      Event: event,
      ...(diagnosis && { Reason: diagnosis.reason }),
      ...(diagnosis?.httpStatus !== undefined && {
        HttpStatus: diagnosis.httpStatus,
      }),
    });
  };
  let decided = false;
  return {
    recovery(
      phase: RecoveryPhase,
      action: 'stalled' | RecoveryOutcome,
      expectedIncident?: number
    ): number | undefined {
      if (closed || (phase !== 'opening' && phase !== 'playing')) return;
      if (action === 'stalled') {
        if (
          incident ||
          expectedIncident !== undefined ||
          incidents >= 3 ||
          (done && !started) ||
          phase !== (started ? 'playing' : 'opening')
        )
          return;
        incidents++;
        incident = phase;
      } else {
        if (
          incident !== phase ||
          incidents !== expectedIncident ||
          !recoveryOutcomes.includes(action) ||
          (action === 'progress' && done && !started)
        )
          return;
        incident = undefined;
      }
      // Capture now: asynchronous observation delivery may outlive this incident.
      enqueue({
        Event: 'recovery',
        Phase: phase,
        Reason: action,
        Incident: incidents,
      });
      return incidents;
    },
    decision(reason: SwitchReason) {
      if (decided) return;
      decided = true;
      enqueue({ Event: 'switch', Reason: reason });
    },
    delayed: () => observe('delayed'),
    started: () => observe('started'),
    closed: () => observe('closed'),
    failed: (diagnosis: StartupDiagnostic) => observe('failed', diagnosis),
    fallback: (diagnosis: StartupDiagnostic) => observe('fallback', diagnosis),
  };
}
export type BrowserStartupReport = ReturnType<typeof beginStartupReport>;
