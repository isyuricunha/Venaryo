import { randomUUID } from 'node:crypto';
import { getDb } from '../db.js';
import { raw, sql } from '../sql.js';
import type { DbDriver } from '../driver/types.js';

export const notificationHistoryKinds = [
  'catalog',
  'episode',
  'notice',
] as const;
export const notificationHistoryChannels = [
  'webhook',
  'inbox',
  'device',
] as const;
export const notificationHistoryStates = [
  'attempted',
  'accepted',
  'confirmed',
  'ambiguous',
  'rate_limited',
  'error',
  'published',
  'withdrawn',
  'read',
  'feed_written',
  'queued',
] as const;
type Kind = (typeof notificationHistoryKinds)[number];
type Channel = (typeof notificationHistoryChannels)[number];
type State = (typeof notificationHistoryStates)[number];
type NextAction = 'retry_scheduled' | 'next_check' | 'abandoned';
export type NotificationHistoryOutcome = {
  state: Extract<
    State,
    'accepted' | 'confirmed' | 'ambiguous' | 'rate_limited' | 'error'
  >;
  httpStatus?: number;
  retryAfterMs?: number;
};
type Event = {
  kind: Kind;
  channel: Channel;
  state: State;
  count: number;
  attempt?: number;
  availableAt?: number | null;
  expiresAt?: number | null;
  httpStatus?: number;
};
type Search = {
  days: 1 | 7 | 30;
  limit: number;
  kind?: Kind;
  channel?: Channel;
  state?: State;
  beforeAt?: number;
  beforeId?: string;
};
type Row = {
  id: string;
  kind: Kind;
  channel: Channel;
  state: State;
  at: number | string;
  finished_at: number | string | null;
  item_count: number | string;
  http_status: number | null;
  attempt: number | null;
  retry_after_ms: number | string | null;
  next_action: NextAction | null;
  next_at: number | string | null;
  available_at: number | string | null;
  expires_at: number | string | null;
};
const day = 86400000;
const retention = 30 * day;
const cap = 50_000;
let failures = 0;
let lastFailure = 0;
let writesUntilPrune = 0;
const timestamp = (v: number | string | null) =>
  v === null ? null : Number(v);
const intOrNull = (
  v: number | undefined | null,
  min = 0,
  max = Number.MAX_SAFE_INTEGER
) => (v != null && Number.isSafeInteger(v) && v >= min && v <= max ? v : null);
function writeFailed() {
  failures = Math.min(Number.MAX_SAFE_INTEGER, failures + 1);
  if (Date.now() - lastFailure > 60_000) {
    lastFailure = Date.now();
    void import('../../logging/logger.js')
      .then(({ createLogger }) =>
        createLogger('notification-history').warn(
          'Unable to record notification history; notification behavior is unchanged'
        )
      )
      .catch(() => undefined);
  }
}
function result(r: Row) {
  return {
    id: r.id,
    kind: r.kind,
    channel: r.channel,
    state: r.state,
    at: Number(r.at),
    finishedAt: timestamp(r.finished_at),
    count: Number(r.item_count),
    httpStatus: r.http_status,
    attempt: r.attempt,
    retryAfterMs: timestamp(r.retry_after_ms),
    nextAction: r.next_action,
    nextAt: timestamp(r.next_at),
    availableAt: timestamp(r.available_at),
    expiresAt: timestamp(r.expires_at),
  };
}

// Limit lock waits specifically for the observer. PostgreSQL timeouts are
// transaction-local; SQLite disables its synchronous busy handler only while
// this transaction holds the driver mutex. Other queries keep their policy.
async function historyDb<T>(fn: (db: DbDriver) => Promise<T>): Promise<T> {
  const db = getDb();
  if (db.dialect === 'sqlite')
    return db.tx(fn, { sqliteBusyTimeout: 'fail-fast' });
  return db.tx(async (tx) => {
    await tx.exec("SET LOCAL lock_timeout = '250ms'");
    await tx.exec("SET LOCAL statement_timeout = '1000ms'");
    return fn(tx);
  });
}

// Existing delivery/read actions must continue if the audit subsystem fails.
// No user-controlled content, account identifiers, webhook fingerprints,
// channel identifiers, provider bodies or credentials enter this interface.
export const NotificationHistoryRepository = {
  async record(
    event: Event,
    now = Date.now(),
    id = randomUUID()
  ): Promise<string | undefined> {
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        id
      ) ||
      !Number.isSafeInteger(event.count) ||
      event.count < 0 ||
      event.count > 100_000 ||
      !notificationHistoryKinds.includes(event.kind) ||
      !notificationHistoryChannels.includes(event.channel) ||
      !notificationHistoryStates.includes(event.state)
    )
      return;
    try {
      await historyDb((db) =>
        db.exec(sql`INSERT INTO notification_history
        (id,kind,channel,state,at,finished_at,item_count,attempt,available_at,expires_at,http_status)
        VALUES (${id},${event.kind},${event.channel},${event.state},${now},
          ${event.state === 'attempted' ? null : now},${event.count},
          ${intOrNull(event.attempt, 1, 100)},${intOrNull(event.availableAt)},${intOrNull(event.expiresAt)},${intOrNull(event.httpStatus, 100, 599)})`)
      );
      // Keep the retained row count close to its cap even under bursts. The
      // scheduled prune cleans up when no notifications arrive at all.
      if (--writesUntilPrune <= 0) {
        writesUntilPrune = 128;
        try {
          await this.prune(now);
        } catch {
          writeFailed();
        }
      }
      return id;
    } catch {
      writeFailed();
      return;
    }
  },
  async finish(
    id: string | undefined,
    outcome: NotificationHistoryOutcome,
    now = Date.now()
  ) {
    if (!id) return;
    try {
      await historyDb((db) =>
        db.exec(sql`UPDATE notification_history SET state=${outcome.state},finished_at=${now},
        http_status=${intOrNull(outcome.httpStatus, 100, 599)},retry_after_ms=${intOrNull(outcome.retryAfterMs)}
        WHERE id=${id} AND state='attempted'`)
      );
    } catch {
      writeFailed();
    }
  },
  async next(id: string | undefined, action: NextAction, nextAt?: number) {
    if (!id) return;
    try {
      await historyDb((db) =>
        db.exec(sql`UPDATE notification_history SET next_action=${action},next_at=${intOrNull(nextAt)}
        WHERE id=${id}`)
      );
    } catch {
      writeFailed();
    }
  },
  async prune(now = Date.now(), maxRows = cap) {
    return historyDb(async (db) => {
      // Bounds the ledger without touching source queues or read receipts.
      const expired = await db.exec(
        sql`DELETE FROM notification_history WHERE at<${now - retention}`
      );
      const boundary = await db.maybeOne<{ at: number | string; id: string }>(
        sql`SELECT at,id FROM notification_history ORDER BY at DESC,id DESC LIMIT 1 OFFSET ${Math.max(1, maxRows) - 1}`
      );
      const removed = boundary
        ? await db.exec(sql`DELETE FROM notification_history WHERE at<${Number(boundary.at)}
          OR (at=${Number(boundary.at)} AND id<${boundary.id})`)
        : { rowCount: 0 };
      return expired.rowCount + removed.rowCount;
    });
  },
  async list(input: Search, now = Date.now()) {
    return historyDb(async (db) => {
      const since = now - input.days * day;
      const filter = sql`at>=${since} ${input.kind ? sql`AND kind=${input.kind}` : raw('')}
      ${input.channel ? sql`AND channel=${input.channel}` : raw('')}
      ${input.state ? sql`AND state=${input.state}` : raw('')}`;
      const cursor =
        input.beforeAt !== undefined && input.beforeId !== undefined
          ? sql`AND (at<${input.beforeAt} OR (at=${input.beforeAt} AND id<${input.beforeId}))`
          : raw('');
      const limit = Math.max(1, Math.min(100, input.limit));
      const rows =
        await db.query<Row>(sql`SELECT id,kind,channel,state,at,finished_at,item_count,http_status,
      attempt,retry_after_ms,next_action,next_at,available_at,expires_at FROM notification_history WHERE ${filter} ${cursor}
      ORDER BY at DESC,id DESC LIMIT ${limit + 1}`);
      const items = rows.slice(0, limit).map(result);
      const last = items.at(-1);
      const counts = await db.query<{ state: State; count: number | string }>(
        sql`SELECT state,COUNT(*) AS count FROM notification_history WHERE ${filter} GROUP BY state`
      );
      const pending = await db.one<{
        total: number | string;
        due: number | string | null;
        oldest: number | string | null;
        next_at: number | string | null;
      }>(
        sql`SELECT COUNT(*) AS total, SUM(CASE WHEN discord_due<=${now} THEN 1 ELSE 0 END) AS due,
        MIN(created) AS oldest,MIN(discord_due) AS next_at FROM episode_alerts WHERE discord_due IS NOT NULL`
      );
      // Existing native receipts are real reads, not an estimate of delivery.
      // They represent retained rows only, excluding deleted accounts/notices.
      const noticeReads = await db.count(
        sql`SELECT COUNT(*) FROM venaryo_notice_reads WHERE read_at>=${since}`
      );
      const episodeReads = await db.count(
        sql`SELECT COUNT(*) FROM episode_alerts WHERE seen=1 AND created>=${since}`
      );
      return {
        items,
        next: rows.length > limit && last ? { at: last.at, id: last.id } : null,
        counts: Object.fromEntries(
          counts.map((r) => [r.state, Number(r.count)])
        ),
        pending: {
          total: Number(pending.total),
          due: Number(pending.due ?? 0),
          oldest: timestamp(pending.oldest),
          nextAt: timestamp(pending.next_at),
        },
        retainedReads: { notices: noticeReads, episodes: episodeReads },
        retentionDays: 30,
        retentionRows: cap,
        writeFailures: failures,
        generatedAt: now,
      };
    });
  },
};
