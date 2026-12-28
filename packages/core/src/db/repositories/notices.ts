import { randomUUID } from 'node:crypto';
import type { DbDriver } from '../driver/types.js';
import { getDb } from '../db.js';
import { raw, sql, type SqlFragment } from '../sql.js';
import type {
  AdminNotice,
  NoticeInput,
  NoticeKind,
  NoticeProvider,
  NoticeStatus,
  NoticeTarget,
  ViewerNotice,
} from './notice-contract.js';

type Owner = { uuid: string; profile: string };
type Page = { limit: number; offset: number };
export type NoticeQueryTarget = Omit<NoticeTarget, 'label'>;
type Row = {
  id: string;
  title: string;
  body: string;
  severity: NoticeInput['severity'];
  banner: number;
  notify_device: number;
  target_kind: NoticeKind | null;
  provider: NoticeProvider | null;
  provider_id: string | null;
  target_label: string | null;
  starts_at: number | string | null;
  expires_at: number | string | null;
  published_at: number | string | null;
  created_at: number | string;
  updated_at: number | string;
  status: NoticeStatus;
  revision: number;
  receipt?: number | null;
  [key: string]: unknown;
};
const num = (x: number | string | null): number | null =>
  x === null ? null : Number(x);
const target = (r: Row): NoticeTarget | null =>
  r.target_kind === null
    ? null
    : {
        kind: r.target_kind,
        provider: r.provider!,
        id: r.provider_id!,
        label: r.target_label!,
      };
const common = (r: Row) => ({
  id: r.id,
  title: r.title,
  body: r.body,
  severity: r.severity,
  banner: !!r.banner,
  target: target(r),
  startsAt: num(r.starts_at),
  expiresAt: num(r.expires_at),
  revision: Number(r.revision),
});
const admin = (r: Row): AdminNotice => ({
  ...common(r),
  notifyDevice: !!r.notify_device,
  status: r.status,
  createdAt: Number(r.created_at),
  updatedAt: Number(r.updated_at),
  publishedAt: num(r.published_at),
});
const viewer = (r: Row): ViewerNotice => ({
  ...common(r),
  publishedAt: Number(r.published_at),
  read: r.receipt !== null && r.receipt !== undefined,
});
const visible = (now: number) => sql`n.status = 'published'
  AND (n.starts_at IS NULL OR n.starts_at <= ${now})
  AND (n.expires_at IS NULL OR n.expires_at > ${now})`;
const reads = (
  o: Owner
) => sql`LEFT JOIN venaryo_notice_reads r ON r.notice_id=n.id AND r.account_uuid=${o.uuid}
  AND r.profile_id=${o.profile} AND r.revision=n.revision`;
const recent = raw(
  'ORDER BY CASE WHEN n.starts_at > n.published_at THEN n.starts_at ELSE n.published_at END DESC, n.published_at DESC, n.id DESC'
);
const fields = raw(
  'n.id,n.title,n.body,n.severity,n.banner,n.target_kind,n.provider,n.provider_id,n.target_label,n.starts_at,n.expires_at,n.published_at,n.revision'
);
const byTarget = (t: NoticeQueryTarget) =>
  sql`n.target_kind=${t.kind} AND n.provider=${t.provider} AND n.provider_id=${t.id}`;
const same = (current: AdminNotice, v: NoticeInput) =>
  current.title === v.title &&
  current.body === v.body &&
  current.severity === v.severity &&
  current.banner === v.banner &&
  current.notifyDevice === !!v.notifyDevice &&
  current.startsAt === v.startsAt &&
  current.expiresAt === v.expiresAt &&
  current.target?.kind === v.target?.kind &&
  current.target?.provider === v.target?.provider &&
  current.target?.id === v.target?.id &&
  current.target?.label === v.target?.label;
const nextTime = (old: AdminNotice) => Math.max(Date.now(), old.updatedAt + 1);
export class NoticeError extends Error {
  constructor(
    readonly status: 404 | 409 | 422,
    message: string
  ) {
    super(message);
  }
}
async function locked(db: DbDriver, id: string): Promise<AdminNotice> {
  const row =
    await db.maybeOne<Row>(sql`SELECT * FROM venaryo_notices WHERE id=${id}
    ${db.dialect === 'postgres' ? raw('FOR UPDATE') : raw('')}`);
  if (!row) throw new NoticeError(404, 'Notice not found');
  return admin(row);
}
function requireCurrent(old: AdminNotice, expected: number): void {
  if (old.updatedAt !== expected)
    throw new NoticeError(
      409,
      'The notice has changed; reload before continuing'
    );
}
async function snapshot<T>(fn: (tx: DbDriver) => Promise<T>): Promise<T> {
  return getDb().tx(async (tx) => {
    // The badge, banner and list must reflect the same publication state.
    if (tx.dialect === 'postgres')
      await tx.exec(
        'SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY'
      );
    return fn(tx);
  });
}
async function page(
  db: DbDriver,
  o: Owner,
  p: Page,
  scope: SqlFragment,
  now: number
) {
  const rows = await db.query<Row>(sql`SELECT ${fields}, r.revision AS receipt
    FROM venaryo_notices n ${reads(o)} WHERE ${visible(now)} AND ${scope} ${recent} LIMIT ${p.limit} OFFSET ${p.offset}`);
  return rows.map(viewer);
}
export class NoticeRepository {
  static list(p: Page) {
    return snapshot(async (db) => ({
      items: (
        await db.query<Row>(
          sql`SELECT * FROM venaryo_notices ORDER BY updated_at DESC,id DESC LIMIT ${p.limit} OFFSET ${p.offset}`
        )
      ).map(admin),
      total: await db.count('SELECT COUNT(*) FROM venaryo_notices'),
    }));
  }
  static async create(v: NoticeInput, actor: string) {
    const id = randomUUID(),
      now = Date.now(),
      t = v.target;
    const row = await getDb().one<Row>(sql`INSERT INTO venaryo_notices
      (id,title,body,severity,banner,notify_device,target_kind,provider,provider_id,target_label,starts_at,expires_at,
       status,revision,created_at,updated_at,created_by,updated_by) VALUES
      (${id},${v.title},${v.body},${v.severity},${+v.banner},${Number(!!v.notifyDevice)},${t?.kind ?? null},${t?.provider ?? null},
       ${t?.id ?? null},${t?.label ?? null},${v.startsAt},${v.expiresAt},'draft',1,${now},${now},${actor},${actor}) RETURNING *`);
    return admin(row);
  }
  static edit(id: string, v: NoticeInput, actor: string, expected: number) {
    return getDb().tx(async (db) => {
      const old = await locked(db, id);
      requireCurrent(old, expected);
      if (same(old, v)) return old;
      const t = v.target,
        now = nextTime(old);
      return admin(
        await db.one<Row>(sql`UPDATE venaryo_notices SET title=${v.title}, body=${v.body},
        severity=${v.severity},banner=${+v.banner},notify_device=${Number(!!v.notifyDevice)},target_kind=${t?.kind ?? null},provider=${t?.provider ?? null},provider_id=${t?.id ?? null},
        target_label=${t?.label ?? null},starts_at=${v.startsAt},expires_at=${v.expiresAt},updated_at=${now},updated_by=${actor},
        revision=revision+1 WHERE id=${id} RETURNING *`)
      );
    });
  }
  static status(
    id: string,
    status: 'published' | 'withdrawn',
    actor: string,
    expected: number
  ) {
    return getDb().tx(async (db) => {
      const old = await locked(db, id);
      requireCurrent(old, expected);
      if (old.status === status) return old;
      const now = nextTime(old);
      if (
        status === 'published' &&
        old.expiresAt !== null &&
        old.expiresAt <= Date.now()
      )
        throw new NoticeError(422, 'The end time has already passed');
      if (status === 'withdrawn' && old.status === 'draft')
        throw new NoticeError(409, 'The notice has not been published');
      const published = status === 'published' ? Date.now() : old.publishedAt;
      return admin(
        await db.one<Row>(sql`UPDATE venaryo_notices SET status=${status}, published_at=${published},
        revision=revision+1, updated_at=${now}, updated_by=${actor} WHERE id=${id} RETURNING *`)
      );
    });
  }
  static remove(id: string, expected: number) {
    return getDb().tx(async (db) => {
      const old = await locked(db, id);
      requireCurrent(old, expected);
      await db.exec(sql`DELETE FROM venaryo_notices WHERE id=${id}`);
    });
  }
  static inbox(o: Owner, p: Page, now = Date.now()) {
    return snapshot(async (db) => {
      const scope = raw('n.target_kind IS NULL');
      const counts = await db.one<{
        total: number | string;
        read_count: number | string;
      }>(sql`SELECT COUNT(*) AS total,COUNT(r.notice_id) AS read_count
        FROM venaryo_notices n ${reads(o)} WHERE ${visible(now)} AND ${scope}`);
      // A badge may include notices outside this page. Expose the next UTC
      // boundary at which the count can change without a publication/edit.
      const clock = await db.one<{
        boundary: number | string | null;
      }>(sql`SELECT MIN(
        CASE WHEN n.starts_at > ${now} THEN n.starts_at ELSE n.expires_at END
      ) AS boundary FROM venaryo_notices n ${reads(o)}
        WHERE n.status='published' AND n.target_kind IS NULL AND r.notice_id IS NULL
        AND (n.expires_at IS NULL OR n.expires_at > ${now})
        AND (n.starts_at > ${now} OR n.expires_at > ${now})`);
      const banner =
        await db.maybeOne<Row>(sql`SELECT ${fields},r.revision AS receipt FROM venaryo_notices n ${reads(o)}
        WHERE ${visible(now)} AND ${scope} AND n.banner=1 AND r.notice_id IS NULL ${recent} LIMIT 1`);
      return {
        items: await page(db, o, p, scope, now),
        total: Number(counts.total),
        unreadCount: Number(counts.total) - Number(counts.read_count),
        banner: banner ? viewer(banner) : null,
        countValidUntil: num(clock.boundary),
      };
    });
  }
  // The notification channel has no access to title notices or read actions.
  static async device(o: Owner, now = Date.now()) {
    const lifetime = 30 * 86_400_000;
    // Apply one limit after merging both feeds, not before comparing their ages.
    const rows = await getDb().query<Row>(sql`
      SELECT id,title,body,revision,expires_at,feed_kind FROM (
        SELECT n.id,n.title,n.body,n.revision,n.expires_at, 'notice' AS feed_kind,
          CASE WHEN n.starts_at>n.published_at THEN n.starts_at ELSE n.published_at END AS available_at,
          n.published_at AS published_at
        FROM venaryo_notices n ${reads(o)}
        WHERE ${visible(now)} AND n.target_kind IS NULL AND n.notify_device=1 AND r.notice_id IS NULL
        UNION ALL
        SELECT a.id,a.title,a.body,1 AS revision,a.created+${lifetime} AS expires_at, 'episode' AS feed_kind,
          a.created AS available_at,a.created AS published_at
        FROM episode_alerts a WHERE a.uuid=${o.uuid} AND a.profile=${o.profile}
          AND a.seen=0 AND a.created>${now - lifetime}
      ) AS feed ORDER BY available_at DESC,published_at DESC,id DESC LIMIT 50`);
    return {
      counts: {
        notice: rows.filter((r) => r.feed_kind === 'notice').length,
        episode: rows.filter((r) => r.feed_kind === 'episode').length,
      },
      items: rows.map((r) => ({
        id: r.id,
        revision: Number(r.revision),
        title: r.title,
        body: r.body,
        expiresAt: num(r.expires_at),
      })),
    };
  }
  static title(o: Owner, t: NoticeQueryTarget, p: Page, now = Date.now()) {
    const scope = byTarget(t);
    return snapshot(async (db) => ({
      items: await page(db, o, p, scope, now),
      total: await db.count(
        sql`SELECT COUNT(*) FROM venaryo_notices n WHERE ${visible(now)} AND ${scope}`
      ),
    }));
  }
  static mark(o: Owner, id: string, revision: number, now = Date.now()) {
    return getDb().tx(async (db) => {
      const row = await db.maybeOne<{
        revision: number;
      }>(sql`SELECT n.revision FROM venaryo_notices n WHERE n.id=${id} AND ${visible(now)}
        ${db.dialect === 'postgres' ? raw('FOR SHARE') : raw('')}`);
      if (!row) throw new NoticeError(404, 'Notice not found');
      if (row.revision !== revision)
        throw new NoticeError(
          409,
          'Notice updated; refresh before marking as read'
        );
      const changed =
        await db.exec(sql`INSERT INTO venaryo_notice_reads(notice_id,account_uuid,profile_id,revision,read_at)
        VALUES (${id},${o.uuid},${o.profile},${revision},${now})
        ON CONFLICT (notice_id,account_uuid,profile_id) DO UPDATE SET revision=excluded.revision,read_at=excluded.read_at
        WHERE venaryo_notice_reads.revision < excluded.revision`);
      return changed.rowCount;
    });
  }
  static async markAll(o: Owner, now = Date.now()) {
    const globalReceipts = sql`INSERT INTO venaryo_notice_reads(notice_id,account_uuid,profile_id,revision,read_at)
      SELECT n.id,${o.uuid},${o.profile},n.revision,${now} FROM venaryo_notices n ${reads(o)}
      WHERE ${visible(now)} AND n.published_at<=${now}
        AND n.target_kind IS NULL AND r.notice_id IS NULL
      ORDER BY n.id
      ON CONFLICT (notice_id,account_uuid,profile_id) DO UPDATE SET revision=excluded.revision,read_at=excluded.read_at
      WHERE venaryo_notice_reads.revision < excluded.revision`;
    const personalReceipts = sql`UPDATE episode_alerts SET seen=1 WHERE uuid=${o.uuid} AND profile=${o.profile}
      AND seen=0 AND created>${now - 30 * 86_400_000} AND created<=${now}`;
    return getDb().tx(async (db) => {
      if (db.dialect === 'postgres') {
        // Both writes share one statement snapshot. READ COMMITTED lets a
        // concurrent idempotent receipt recheck its predicate after waiting,
        // rather than raising a serialization failure for an already-read row.
        await db.exec('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
        const counts = await db.one<{
          notice: number | string;
          episode: number | string;
        }>(sql`WITH global_receipts AS (
          ${globalReceipts} RETURNING notice_id
        ), personal_receipts AS (
          ${personalReceipts} RETURNING id
        ) SELECT (SELECT COUNT(*) FROM global_receipts) AS notice,
          (SELECT COUNT(*) FROM personal_receipts) AS episode`);
        return {
          notice: Number(counts.notice),
          episode: Number(counts.episode),
        };
      } else {
        // SQLite serializes this transaction under its connection mutex.
        const notice = await db.exec(globalReceipts);
        const episode = await db.exec(personalReceipts);
        return { notice: notice.rowCount, episode: episode.rowCount };
      }
    });
  }
}
