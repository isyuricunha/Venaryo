import type { SourceInfo } from '@/lib/jellyfin/types';
import { downloadSelection } from './selection';

export const HLS_PREPARATION_MS = 16 * 60_000;
export const HLS_PREPARE_REQUEST_MS = 20_000;
const ID = /^[a-f0-9]{48}$/;
const KEY = /^[a-f0-9]{64}$/;

export type HlsError =
  | 'unsupported'
  | 'unavailable'
  | 'authorization'
  | 'rate-limit'
  | 'resource-limit'
  | 'cancelled';

/** Fixed source-failure classifications, never provider response text. */
export function hlsSourceError(
  error: HlsError | 'invalid' | 'timeout' | 'queue-save'
): string | undefined {
  switch (error) {
    case 'unsupported':
      return 'hls-unsupported';
    case 'unavailable':
      return 'hls-unavailable';
    case 'timeout':
      return 'hls-timeout';
  }
}

export type HlsProgress = {
  segmentsDone?: number;
  segmentsTotal?: number;
  bytes?: number;
};

export type HlsPreparation = {
  id?: string;
  startedAt: number;
  selection: ReturnType<typeof downloadSelection>;
  progress?: HlsProgress;
};

export type HlsReply = {
  Id: string;
  State: 'preparing' | 'ready' | 'failed';
  Format: 'mkv';
  Progress?: HlsProgress;
  Error?: HlsError;
  RetryAfterMs: number;
};

export function hlsDownload(source: SourceInfo): boolean {
  return (
    source.VenaryoDownloadFormat === 'hls-mkv' &&
    !source.IsInfiniteStream &&
    !!source.Id &&
    KEY.test(source.VenaryoDownloadKey ?? '')
  );
}

export function preparationOf(
  source: SourceInfo,
  now = Date.now()
): HlsPreparation | undefined {
  if (!hlsDownload(source)) return;
  return { startedAt: now, selection: downloadSelection(source) };
}

export function validHlsId(id: unknown): id is string {
  return typeof id === 'string' && ID.test(id);
}

/** The native queue receives a completed, first-party artifact path only. */
export function hlsArtifactFilePath(id: string): string {
  if (!validHlsId(id)) throw Error('invalid HLS artifact');
  return `/Venaryo/Downloads/${id}/File`;
}

const boundedInteger = (v: unknown) =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : undefined;

export function parseHlsReply(raw: unknown): HlsReply | undefined {
  if (!raw || typeof raw !== 'object') return;
  const o = raw as Record<string, unknown>;
  if (
    !validHlsId(o.Id) ||
    o.Format !== 'mkv' ||
    typeof o.State !== 'string' ||
    !['preparing', 'ready', 'failed'].includes(o.State)
  )
    return;
  const state = o.State as HlsReply['State'];
  const validErrors: HlsError[] = [
    'unsupported',
    'unavailable',
    'authorization',
    'rate-limit',
    'resource-limit',
    'cancelled',
  ];
  if (state === 'failed' && !validErrors.includes(o.Error as HlsError)) return;
  const p =
    o.Progress && typeof o.Progress === 'object'
      ? (o.Progress as Record<string, unknown>)
      : undefined;
  const progress = p
    ? {
        segmentsDone: boundedInteger(p.segmentsDone),
        segmentsTotal: boundedInteger(p.segmentsTotal),
        bytes: boundedInteger(p.bytes),
      }
    : undefined;
  return {
    Id: o.Id,
    State: state,
    Format: 'mkv',
    ...(state === 'failed' && { Error: o.Error as HlsError }),
    ...(progress && { Progress: progress }),
    RetryAfterMs: Math.min(
      5000,
      Math.max(750, boundedInteger(o.RetryAfterMs) ?? 1000)
    ),
  };
}

/** Browser-compatible bounded pause; no callback survives cancellation. */
export function hlsDelay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const done = () => {
      signal.removeEventListener('abort', cancel);
      resolve();
    };
    const timer = setTimeout(done, ms);
    const cancel = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
      reject(signal.reason);
    };
    signal.addEventListener('abort', cancel, { once: true });
  });
}

export type HlsPollTransport = {
  start(signal: AbortSignal): Promise<unknown>;
  /** Undefined means the old authenticated artifact is no longer available. */
  status(id: string, signal: AbortSignal): Promise<unknown | undefined>;
};

/** Poll only the opaque ID returned by this authenticated preparation. A
 * vanished persisted ID may be re-prepared once; the same selection is used. */
export async function waitForHlsArtifact(
  transport: HlsPollTransport,
  initialId: string | undefined,
  signal: AbortSignal,
  current: () => boolean,
  update: (reply: HlsReply) => Promise<void>,
  sleep: typeof hlsDelay = hlsDelay
): Promise<HlsReply> {
  let id = initialId;
  if (id !== undefined && !validHlsId(id)) throw Error('invalid HLS artifact');
  let restarted = false;
  while (current() && !signal.aborted) {
    const raw = id
      ? await transport.status(id, signal)
      : await transport.start(signal);
    if (!current() || signal.aborted) break;
    if (raw === undefined && id && !restarted) {
      id = undefined;
      restarted = true;
      continue;
    }
    const parsed = parseHlsReply(raw);
    if (!parsed || (id && parsed.Id !== id))
      throw Error('invalid HLS preparation response');
    id = parsed.Id;
    await update(parsed);
    if (!current() || signal.aborted) break;
    if (parsed.State !== 'preparing') return parsed;
    await sleep(parsed.RetryAfterMs, signal);
  }
  throw Error('HLS preparation interrupted');
}
