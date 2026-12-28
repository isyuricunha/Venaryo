import type {
  NotificationHistoryOutcome,
  NotificationHistoryRepository as HistoryRepo,
} from '@aiostreams/core';
import { DiscordHttpError, sendDigest, type Entry } from './catalog-digest.js';

type History = typeof HistoryRepo;
type Event = Parameters<History['record']>[0];
// A non-essential observer cannot stop production sends, receipt writes or
// queue updates (including when the database is briefly unavailable).
async function history(): Promise<History | undefined> {
  try {
    return (await import('@aiostreams/core')).NotificationHistoryRepository;
  } catch {
    return undefined;
  }
}
export async function recordNotification(event: Event) {
  try {
    return await (await history())?.record(event);
  } catch {
    return undefined;
  }
}
export async function nextNotification(
  id: string | undefined,
  action: 'retry_scheduled' | 'next_check' | 'abandoned',
  due?: number
) {
  try {
    await (await history())?.next(id, action, due);
  } catch {
    /* independent observer */
  }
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
  // The ledger write happens before sendDigest starts its 8s HTTP clock.
  obs.id = await recordNotification({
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
  const finish = async (outcome: NotificationHistoryOutcome) => {
    try {
      await (await history())?.finish(obs.id, outcome);
    } catch {
      /* independent observer */
    }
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
    await finish({ state: accepted ? 'confirmed' : 'accepted', httpStatus });
    return receipt;
  } catch (error) {
    {
      const http = error instanceof DiscordHttpError ? error : undefined;
      await finish({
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
        await nextNotification(obs.id, 'next_check');
    }
    throw error;
  }
}
