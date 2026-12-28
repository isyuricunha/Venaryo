import { randomBytes } from 'node:crypto';
import { getDb } from '../db.js';
import { sql, type SqlFragment } from '../sql.js';

const sessionId = /^[0-9a-f]{64}$/;
const day = 86_400_000;
const idleLimit = 90 * day;
const touchInterval = 15 * 60_000;

export interface ViewerSessionMetadata {
  profileId: string;
  device: string;
  client: string;
  version: string;
}

interface ViewerSessionRow {
  id: string;
  profile_id: string | null;
  created_at: string | number | null;
  last_used_at: string | number | null;
  expires_at: string | number;
  device_name: string | null;
  client_name: string | null;
  client_version: string | null;
  [key: string]: unknown;
}

const clean = (value: string) =>
  Array.from(
    value
      .normalize('NFC')
      .replace(/[\p{C}]/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  )
    .slice(0, 120)
    .join('');

/** A null scope is the account owner. A profile can see its own sign-ins and this device. */
const scopeOf = (uuid: string, profileScope: string | null, current: string) =>
  profileScope === null
    ? sql`uuid = ${uuid}`
    : sql`uuid = ${uuid} AND (profile_id = ${profileScope} OR id = ${current})`;

const nullableTime = (v: string | number | null) =>
  v === null ? null : Number(v);

/** Shared by all replicas. An ID is a lookup key, not an authentication credential. */
export class DirectMediaSessionRepository {
  /** Call only after a new user sign-in, never on grant refresh or profile switch. */
  static async create(
    uuid: string,
    now = Date.now(),
    metadata?: ViewerSessionMetadata
  ): Promise<string> {
    const id = randomBytes(32).toString('hex');
    await getDb().tx(async (db) => {
      // Each login removes more expired rows than it inserts. No growing tombstones.
      await db.exec(sql`DELETE FROM direct_media_sessions WHERE id IN (
        SELECT id FROM direct_media_sessions WHERE expires_at <= ${now}
        ORDER BY expires_at LIMIT 128)`);
      await db.exec(sql`INSERT INTO direct_media_sessions
        (id, uuid, expires_at, profile_id, created_at, last_used_at, device_name, client_name, client_version)
        VALUES (${id}, ${uuid}, ${now + idleLimit}, ${metadata?.profileId ?? null},
          ${now}, ${now}, ${metadata ? clean(metadata.device) : null},
          ${metadata ? clean(metadata.client) : null}, ${metadata ? clean(metadata.version) : null})`);
    });
    return id;
  }

  static async isActive(
    id: string | undefined,
    now = Date.now()
  ): Promise<boolean> {
    if (!id || !sessionId.test(id)) return false;
    return !!(await getDb()
      .maybeOne(sql`SELECT 1 AS active FROM direct_media_sessions
      WHERE id = ${id} AND expires_at > ${now}`));
  }

  /** Only extend an existing live record. A late renewal cannot recreate a logout. */
  static async renew(
    id: string | undefined,
    now = Date.now()
  ): Promise<boolean> {
    if (!id || !sessionId.test(id)) return false;
    if (
      await getDb().maybeOne(sql`SELECT 1 AS active FROM direct_media_sessions
      WHERE id = ${id} AND expires_at > ${now + idleLimit - day}`)
    )
      return true;
    const result = await getDb().exec(sql`UPDATE direct_media_sessions
      SET expires_at = ${now + idleLimit} WHERE id = ${id} AND expires_at > ${now}`);
    return result.rowCount === 1;
  }

  /** Check the login is still live and belongs to the account, never renew a revoked row. */
  static async activeFor(
    id: string | undefined,
    uuid: string,
    now = Date.now()
  ): Promise<boolean> {
    if (!id || !sessionId.test(id)) return false;
    return !!(await getDb()
      .maybeOne(sql`SELECT 1 AS active FROM direct_media_sessions
      WHERE id = ${id} AND uuid = ${uuid} AND expires_at > ${now}`));
  }

  /** Update usage at most once per interval. The original login scope never changes on profile switch. */
  static async touch(
    id: string,
    uuid: string,
    metadata: ViewerSessionMetadata,
    now = Date.now()
  ): Promise<boolean> {
    if (!sessionId.test(id)) return false;
    const db = getDb();
    const row = await db.maybeOne<{
      last_used_at: string | number | null;
      profile_id: string | null;
      device_name: string | null;
      client_name: string | null;
      client_version: string | null;
    }>(
      sql`SELECT last_used_at, profile_id, device_name, client_name, client_version FROM direct_media_sessions
        WHERE id = ${id} AND uuid = ${uuid} AND expires_at > ${now}`
    );
    if (!row) return false;
    const device = clean(metadata.device) || 'Unknown',
      client = clean(metadata.client) || 'Unknown',
      version = clean(metadata.version) || '0';
    const missing = (value: string | null, replacement: string) =>
      !value ||
      (value === 'Unknown' && replacement !== 'Unknown') ||
      (value === '0' && replacement !== '0');
    if (
      row.profile_id !== null &&
      row.last_used_at !== null &&
      Number(row.last_used_at) > now - touchInterval &&
      !missing(row.device_name, device) &&
      !missing(row.client_name, client) &&
      !missing(row.client_version, version)
    )
      return true;
    const result = await db.exec(sql`UPDATE direct_media_sessions
      SET profile_id = COALESCE(profile_id, ${metadata.profileId}),
        last_used_at = ${now},
        expires_at = CASE WHEN expires_at < ${now + idleLimit} THEN ${now + idleLimit} ELSE expires_at END,
        device_name = CASE WHEN device_name IS NULL OR device_name IN ('', 'Unknown') THEN ${device} ELSE device_name END,
        client_name = CASE WHEN client_name IS NULL OR client_name IN ('', 'Unknown') THEN ${client} ELSE client_name END,
        client_version = CASE WHEN client_version IS NULL OR client_version IN ('', '0') THEN ${version} ELSE client_version END
      WHERE id = ${id} AND uuid = ${uuid} AND expires_at > ${now}`);
    return result.rowCount === 1;
  }

  static async listForViewer(
    uuid: string,
    profileScope: string | null,
    current: string,
    offset: number,
    limit: number,
    now = Date.now()
  ) {
    const db = getDb();
    const scope = scopeOf(uuid, profileScope, current);
    const rows =
      await db.query<ViewerSessionRow>(sql`SELECT id, profile_id, created_at, last_used_at, expires_at, device_name, client_name, client_version
      FROM direct_media_sessions WHERE ${scope} AND expires_at > ${now}
      ORDER BY CASE WHEN id = ${current} THEN 0 ELSE 1 END, COALESCE(last_used_at, 0) DESC, id
      LIMIT ${limit} OFFSET ${offset}`);
    const total = await db.count(
      sql`SELECT COUNT(*) FROM direct_media_sessions WHERE ${scope} AND expires_at > ${now}`
    );
    return {
      total,
      sessions: rows.map((r) => ({
        id: r.id,
        current: r.id === current,
        device: r.device_name,
        client: r.client_name,
        version: r.client_version,
        createdAt: nullableTime(r.created_at),
        lastUsedAt: nullableTime(r.last_used_at),
        expiresAt: Number(r.expires_at),
      })),
    };
  }

  private static async revokeScoped(
    uuid: string,
    profileScope: string | null,
    current: string,
    target?: SqlFragment
  ): Promise<number> {
    if (!sessionId.test(current)) return 0;
    const db = getDb();
    const remove = async (executor: typeof db) => {
      // An in-flight request must not revoke other sessions after losing its
      // own. SQLite serializes this single statement; PostgreSQL additionally
      // serializes the account's device-management transactions.
      const now = Date.now();
      const result = await executor.exec(sql`DELETE FROM direct_media_sessions
        WHERE ${scopeOf(uuid, profileScope, current)} AND id <> ${current}
        AND expires_at > ${now}
        ${target ?? sql``}
        AND EXISTS (
          SELECT 1 FROM direct_media_sessions AS acting
          WHERE acting.id = ${current} AND acting.uuid = ${uuid}
            AND acting.expires_at > ${now}
        )`);
      return result.rowCount ?? 0;
    };
    if (db.dialect !== 'postgres') return remove(db);
    return db.tx(async (tx) => {
      await tx.maybeOne(
        sql`SELECT uuid FROM users WHERE uuid = ${uuid} FOR UPDATE`
      );
      return remove(tx);
    });
  }

  static async revokeForViewer(
    uuid: string,
    profileScope: string | null,
    current: string,
    id: string
  ): Promise<boolean> {
    if (!sessionId.test(id) || id === current) return false;
    return (
      (await this.revokeScoped(
        uuid,
        profileScope,
        current,
        sql`AND id = ${id}`
      )) === 1
    );
  }

  static async revokeOthers(
    uuid: string,
    profileScope: string | null,
    current: string
  ): Promise<number> {
    return this.revokeScoped(uuid, profileScope, current);
  }

  static async revoke(id: string | undefined): Promise<void> {
    if (id && sessionId.test(id))
      await getDb().exec(
        sql`DELETE FROM direct_media_sessions WHERE id = ${id}`
      );
  }
}
