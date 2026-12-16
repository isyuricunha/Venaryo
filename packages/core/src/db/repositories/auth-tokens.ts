import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { getDb } from '../db.js';
import { sql } from '../sql.js';
import { createLogger, constants } from '../../index.js';

const APIError = constants.APIError;
const logger = createLogger('auth-tokens');

export type AuthTokenType = 'invite' | 'password-reset';

export interface AuthTokenRow {
  id: string;
  type: AuthTokenType;
  token_hash: string;
  email: string;
  uuid: string | null;
  created_by: string | null;
  expires_at: number;
  used_at: number | null;
  created_at: number;
  [k: string]: unknown;
}

export interface CreatedToken {
  id: string;
  /** Opaque value handed to the user; only its SHA-256 is stored. */
  token: string;
  email: string;
  expiresAt: number;
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export class AuthTokensRepository {
  /**
   * Create a single-use, expiring token. Returns the opaque token that must
   * only travel inside the email link.
   */
  static async create(
    type: AuthTokenType,
    input: {
      email: string;
      uuid?: string | null;
      createdBy?: string | null;
      ttlMs: number;
    }
  ): Promise<CreatedToken> {
    const token = randomBytes(32).toString('base64url');
    const tokenHash = hashToken(token);
    const now = Date.now();
    const expiresAt = now + input.ttlMs;
    const id = randomUUID();

    const db = getDb();
    try {
      // Opportunistic cleanup of everything already dead.
      await db.exec(
        sql`DELETE FROM auth_tokens
             WHERE expires_at < ${now} OR used_at IS NOT NULL`
      );
      await db.exec(
        sql`INSERT INTO auth_tokens
              (id, type, token_hash, email, uuid, created_by, expires_at, created_at)
            VALUES (${id}, ${type}, ${tokenHash}, ${input.email},
                    ${input.uuid ?? null}, ${input.createdBy ?? null},
                    ${expiresAt}, ${now})`
      );
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      logger.error(`Failed to store ${type} token: ${msg}`);
      throw new APIError(constants.ErrorCode.DATABASE_ERROR);
    }

    return { id, token, email: input.email, expiresAt };
  }

  /**
   * Resolve a valid (right type, unexpired, unused) token row. Does not mark
   * it used: the caller does that inside the same transaction that applies
   * the change, so a failed apply never burns the token.
   */
  static async findValid(
    token: string,
    type: AuthTokenType
  ): Promise<AuthTokenRow | null> {
    if (!token || token.length > 512) return null;
    const tokenHash = hashToken(token);
    const now = Date.now();
    try {
      return await getDb().maybeOne<AuthTokenRow>(
        sql`SELECT id, type, token_hash, email, uuid, created_by,
                   expires_at, used_at, created_at
              FROM auth_tokens
             WHERE token_hash = ${tokenHash}
               AND type = ${type}
               AND used_at IS NULL
               AND expires_at > ${now}`
      );
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      logger.error(`Failed to look up ${type} token: ${msg}`);
      throw new APIError(constants.ErrorCode.DATABASE_ERROR);
    }
  }

  /**
   * Burn a token. Returns false when it was already used in a racing request.
   * Burning before the change it authorises closes the double-spend window;
   * when the authorised change fails, `restore` gives the token back so the
   * holder can retry instead of asking for a fresh invite.
   */
  static async markUsed(id: string): Promise<boolean> {
    const result = await getDb().exec(
      sql`UPDATE auth_tokens SET used_at = ${Date.now()}
           WHERE id = ${id} AND used_at IS NULL`
    );
    return result.rowCount === 1;
  }

  /** Undo a burn whose authorised change failed before taking effect. */
  static async restore(id: string): Promise<void> {
    await getDb().exec(
      sql`UPDATE auth_tokens SET used_at = NULL
           WHERE id = ${id} AND used_at IS NOT NULL`
    );
  }

  static async list(type: AuthTokenType): Promise<AuthTokenRow[]> {
    return getDb().query<AuthTokenRow>(
      sql`SELECT id, type, token_hash, email, uuid, created_by,
                 expires_at, used_at, created_at
            FROM auth_tokens
           WHERE type = ${type}
           ORDER BY created_at DESC`
    );
  }

  /** Hard-delete a pending token (dashboard revoke). */
  static async revoke(id: string, type: AuthTokenType): Promise<boolean> {
    const result = await getDb().exec(
      sql`DELETE FROM auth_tokens WHERE id = ${id} AND type = ${type}`
    );
    return result.rowCount > 0;
  }
}
