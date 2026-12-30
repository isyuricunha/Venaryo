/** A confirmed answer, not a statement about the quality of any particular source. */
export type CinemaNoticeData = {
  until: number;
  release: { date: string; format: 'digital' | 'physical' } | null;
} | null;

type Candidate = {
  Type?: string | null;
  ProductionYear?: number | null;
  PremiereDate?: string | null;
  ProviderIds?: Record<string, string | null | undefined> | null;
};

export function cinemaMovieId(
  item: Candidate,
  year = new Date().getFullYear()
) {
  if (item.Type !== 'Movie') return;
  const premiere = /^(\d{4})-/.exec(item.PremiereDate ?? '');
  // A recent premiere can belong to an older production. Don't discard that title.
  const latest = Math.max(item.ProductionYear || 0, Number(premiere?.[1]) || 0);
  if (latest && latest < year - 1) return;
  const tmdb = item.ProviderIds?.Tmdb;
  if (tmdb && /^[1-9]\d{0,8}$/.test(tmdb)) return tmdb;
  const imdb = item.ProviderIds?.Imdb;
  if (imdb && /^tt\d{7,10}$/.test(imdb)) return imdb;
}

/** Undefined signifies an incomplete/malformed answer. Null is a cacheable negative. */
function parseNotice(value: unknown): CinemaNoticeData | undefined {
  if (value === null) return null;
  if (typeof value !== 'object' || !value) return;
  const { until, release } = value as Record<string, unknown>;
  if (typeof until !== 'number' || !Number.isFinite(until) || until <= 0)
    return;
  if (release === null) return { until, release: null };
  if (typeof release !== 'object' || !release) return;
  const { date, format } = release as Record<string, unknown>;
  if (
    typeof date !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    !Number.isFinite(Date.parse(date)) ||
    new Date(date).toISOString().slice(0, 10) !== date ||
    (format !== 'digital' && format !== 'physical')
  )
    return;
  return { until, release: { date, format } };
}

const MAX_IDS = 8; // The server's limit per batch.
const MAX_ACTIVE = 2;
const MAX_WAITING = 96;
const BATCH_MS = 25;
const DEADLINE_MS = 20_000;
const OUTAGE_MS = 30_000;

type Request = (ids: string[], signal: AbortSignal) => Promise<unknown>;
type Ticket = {
  id: string;
  signal: AbortSignal;
  settle: (value?: CinemaNoticeData) => void;
};

/**
 * One queue per signed-in client. React Query already coalesces concurrent readers
 * of the same title. This groups different titles without letting poster rows
 * compete for every available connection. A disappearing row doesn't start a job.
 */
export class CinemaBatch {
  private queued = new Set<Ticket>();
  private active = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private retryAt = 0;

  constructor(private readonly request: Request) {}

  lookup(id: string, signal: AbortSignal): Promise<CinemaNoticeData> {
    if (
      signal.aborted ||
      Date.now() < this.retryAt ||
      this.queued.size >= MAX_WAITING
    )
      return Promise.reject(new Error('Cinema metadata unavailable'));
    return new Promise((resolve, reject) => {
      const abort = () => {
        this.queued.delete(ticket);
        reject(new DOMException('', 'AbortError'));
      };
      const ticket: Ticket = {
        id,
        signal,
        settle: (value) => {
          signal.removeEventListener('abort', abort);
          if (value === undefined)
            reject(new Error('Cinema metadata unavailable'));
          else resolve(value);
        },
      };
      signal.addEventListener('abort', abort, { once: true });
      this.queued.add(ticket);
      this.schedule();
    });
  }

  private schedule() {
    if (
      !this.queued.size ||
      this.active >= MAX_ACTIVE ||
      this.timer !== undefined
    )
      return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      while (this.queued.size && this.active < MAX_ACTIVE) {
        const tickets: Ticket[] = [];
        const ids = new Set<string>();
        for (const ticket of this.queued) {
          if (ids.size >= MAX_IDS && !ids.has(ticket.id)) break;
          this.queued.delete(ticket);
          tickets.push(ticket);
          ids.add(ticket.id);
        }
        this.active++;
        void this.run(tickets, [...ids]).finally(() => {
          this.active--;
          this.schedule();
        });
      }
    }, BATCH_MS);
  }

  private pauseAfterOutage(tickets: Ticket[]) {
    // Navigation is local cancellation, not evidence of a failing service.
    if (tickets.every(({ signal }) => signal.aborted)) return;
    this.retryAt = Date.now() + OUTAGE_MS;
    for (const ticket of this.queued) ticket.settle();
    this.queued.clear();
  }

  private async run(tickets: Ticket[], ids: string[]) {
    const controller = new AbortController();
    const cancelUnused = () => {
      if (tickets.every(({ signal }) => signal.aborted)) controller.abort();
    };
    for (const { signal } of tickets)
      signal.addEventListener('abort', cancelUnused);
    const timeout = setTimeout(() => controller.abort(), DEADLINE_MS);
    try {
      const result = await this.request(ids, controller.signal);
      if (!result || typeof result !== 'object' || Array.isArray(result))
        throw new Error('Malformed cinema response');
      let conclusive = false;
      let malformed = false;
      for (const ticket of tickets) {
        const value = Object.prototype.hasOwnProperty.call(result, ticket.id)
          ? (result as Record<string, unknown>)[ticket.id]
          : undefined;
        const notice = parseNotice(value);
        // A confirmed negative is conclusive too; preserve partial good answers.
        if (notice !== undefined) conclusive = true;
        else if (Object.prototype.hasOwnProperty.call(result, ticket.id))
          malformed = true;
        ticket.settle(notice);
      }
      // Unknown individual titles are omitted even when the service is healthy.
      // Only corrupt replies or transport/unavailable responses stop the queue.
      if (!conclusive && malformed) this.pauseAfterOutage(tickets);
    } catch {
      // Don't turn one outage into dozens of failing poster requests.
      this.pauseAfterOutage(tickets);
      for (const ticket of tickets) ticket.settle();
    } finally {
      clearTimeout(timeout);
      for (const { signal } of tickets)
        signal.removeEventListener('abort', cancelUnused);
    }
  }
}

export const CINEMA_FRESH_MS = 12 * 3_600_000;
export const CINEMA_NEGATIVE_FRESH_MS = 15 * 60_000;

export function cinemaFreshFor(data: CinemaNoticeData | undefined) {
  return data === null ? CINEMA_NEGATIVE_FRESH_MS : CINEMA_FRESH_MS;
}

export function cinemaExpiresAt(
  data: CinemaNoticeData | undefined,
  updatedAt: number
) {
  // A failed refresh may leave stale data in React Query. Never show it indefinitely.
  return data ? Math.min(data.until, updatedAt + CINEMA_FRESH_MS) : 0;
}
