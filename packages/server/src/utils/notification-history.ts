import { randomUUID } from 'node:crypto';
import type {
  NotificationHistoryOutcome,
  NotificationHistoryRepository as HistoryRepo,
} from '@aiostreams/core';
import { DiscordHttpError, sendDigest, type Entry } from './catalog-digest.js';

type History = typeof HistoryRepo;
type Event = Parameters<History['record']>[0];
type Work = (repo: History) => Promise<unknown>;
const MAX_PENDING = 256;
const work: Work[] = [];
let running = false;
let scheduled = false;
let dropped = 0;
let failed = 0;

export function notificationHistoryObserverStatus() {
  return {
    pending: work.length + Number(running),
    dropped,
    failed,
    capacity: MAX_PENDING,
  };
}

// Never await this queue in a delivery, read or publication path. A stuck
// database operation accounts for one slot; there is one writer and a hard
// cap on queued closures, all containing only fixed codes/counts/timestamps.
// FIFO ordering ensures outcomes and retry observations follow their attempt.
function schedule() {
  if (scheduled || running || !work.length) return;
  scheduled = true;
  setImmediate(() => {
    scheduled = false;
    void runNext();
  });
}
async function runNext() {
  const job = work.shift();
  if (!job) return;
  running = true;
  try {
    const { NotificationHistoryRepository: repo } =
      await import('@aiostreams/core');
    if (repo) await job(repo);
    else failed = Math.min(Number.MAX_SAFE_INTEGER, failed + 1);
  } catch {
    failed = Math.min(Number.MAX_SAFE_INTEGER, failed + 1);
  } finally {
    running = false;
    schedule();
  }
}
function enqueue(job: Work) {
  if (work.length + Number(running) >= MAX_PENDING) {
    dropped = Math.min(Number.MAX_SAFE_INTEGER, dropped + 1);
    return false;
  }
  work.push(job);
  schedule();
  return true;
}
export function recordNotification(event: Event) {
  const id = randomUUID();
  const at = Date.now();
  // Do not retain a caller's object in the queue; explicitly project the only
  // fields allowed in the operational ledger.
  const copy: Event = {
    kind: event.kind,
    channel: event.channel,
    state: event.state,
    count: event.count,
    attempt: event.attempt,
    availableAt: event.availableAt,
    expiresAt: event.expiresAt,
    httpStatus: event.httpStatus,
  };
  return enqueue((repo) => repo.record(copy, at, id)) ? id : undefined;
}
export function nextNotification(
  id: string | undefined,
  action: 'retry_scheduled' | 'next_check' | 'abandoned',
  due?: number
) {
  if (id) enqueue((repo) => repo.next(id, action, due));
}
function finishNotification(
  id: string | undefined,
  outcome: NotificationHistoryOutcome
) {
  if (!id) return;
  const at = Date.now();
  const observation: NotificationHistoryOutcome = {
    state: outcome.state,
    httpStatus: outcome.httpStatus,
    retryAfterMs: outcome.retryAfterMs,
  };
  enqueue((repo) => repo.finish(id, observation, at));
}

type Observation = { id?: string };
type Options = {
  recap?: boolean;
  kind: 'catalog' | 'episode';
  attempt?: number;
  observation?: Observation;
  fetcher?: typeof fetch;
};

export async function sendObservedDigest(
  url: string,
  entries: (string | Entry)[],
  options: Options
) {
  if (!entries.length) return;
  const obs = options.observation ?? {};
  let accepted = false,
    httpStatus: number | undefined,
    attempted = false;
  obs.id = recordNotification({
    kind: options.kind,
    channel: 'webhook',
    state: 'attempted',
    count: Math.min(entries.length, 100_000),
    attempt: options.attempt,
  });
  const send: typeof fetch = async (input, init) => {
    attempted = true;
    const response = await (options.fetcher ?? fetch)(input, init);
    httpStatus = response.status;
    return response;
  };
  try {
    const receipt = await sendDigest(
      url,
      entries,
      send,
      options.recap ?? false,
      options.kind === 'episode' ? 'followed-episode' : 'catalog',
      (confirmed) => {
        accepted = confirmed;
      }
    );
    finishNotification(obs.id, {
      state: accepted ? 'confirmed' : 'accepted',
      httpStatus,
    });
    return receipt;
  } catch (error) {
    const http = error instanceof DiscordHttpError ? error : undefined;
    finishNotification(obs.id, {
      state:
        http?.status === 429
          ? 'rate_limited'
          : http || !attempted
            ? 'error'
            : 'ambiguous',
      httpStatus,
      retryAfterMs: http?.retryAfterMs,
    });
    if (options.kind === 'catalog' && !options.recap)
      nextNotification(obs.id, 'next_check');
    throw error;
  }
}
