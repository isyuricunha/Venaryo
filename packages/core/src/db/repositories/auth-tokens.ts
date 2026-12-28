import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { getDb } from '../db.js';
import { sql } from '../sql.js';
import { createLogger, constants } from '../../index.js';

const APIError = constants.APIError;
const logger = createLogger('auth-tokens');

export type AuthTokenType = 'invite' | 'password-reset';
export type AuthTokenDelivery = 'email' | 'link';

export interface AuthTokenRow {
  id: string;
  type: AuthTokenType;
  token_hash: string;
  delivery: AuthTokenDelivery;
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
   * only be delivered in an invitation or reset link.
   */
  static async create(
    type: AuthTokenType,
    input: {
      email: string;
      delivery?: AuthTokenDelivery;
      uuid?: string | null;
      createdBy?: string | null;
      ttlMs: number;
    }
  ): Promise<CreatedToken> {
    const delivery = input.delivery ?? 'email';
    if (
      !Number.isSafeInteger(input.ttlMs) ||
      input.ttlMs <= 0 ||
      (delivery === 'link'
        ? type !== 'invite' || input.email !== ''
        : !input.email)
    )
      throw new APIError(constants.ErrorCode.BAD_REQUEST);
    const token = randomBytes(32).toString('base64url');
    const tokenHash = hashToken(token);
    const now = Date.now();
    const expiresAt = now + input.ttlMs;
    const id = randomUUID();

    const db = getDb();
    try {
      // Do not delete unexpired claimed invites: an acceptance that failed
      // before creating an account may still restore its claim.
      await db.exec(
        sql`DELETE FROM auth_tokens
             WHERE expires_at < ${now} OR (type = 'password-reset' AND used_at IS NOT NULL)`
      );
      await db.exec(
        sql`INSERT INTO auth_tokens
              (id, type, token_hash, email, uuid, created_by, expires_at, created_at, delivery)
            VALUES (${id}, ${type}, ${tokenHash}, ${input.email},
                    ${input.uuid ?? null}, ${input.createdBy ?? null},
                    ${expiresAt}, ${now}, ${delivery})`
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
   * it used: the caller must atomically claim it with markUsed before applying
   * the change.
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
                   expires_at, used_at, created_at, delivery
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
   * Burn a token. Returns false when already used, expired, or revoked.
   * Burning before the change it authorises closes the double-spend window;
   * when the authorised change fails, `restore` gives the token back so the
   * holder can retry instead of asking for a fresh invite.
   */
  static async markUsed(id: string): Promise<boolean> {
    const now = Date.now();
    const result = await getDb().exec(
      sql`UPDATE auth_tokens SET used_at = ${now}
           WHERE id = ${id} AND used_at IS NULL AND expires_at > ${now}`
    );
    return result.rowCount === 1;
  }

  /** Undo a burn whose authorised change failed before taking effect. */
  static async restore(id: string): Promise<void> {
    await getDb().exec(
      sql`UPDATE auth_tokens SET used_at = NULL
           WHERE id = ${id} AND used_at IS NOT NULL AND expires_at > ${Date.now()}`
    );
  }

  static async list(type: AuthTokenType): Promise<AuthTokenRow[]> {
    return getDb().query<AuthTokenRow>(
      sql`SELECT id, type, token_hash, email, uuid, created_by,
                 expires_at, used_at, created_at, delivery
            FROM auth_tokens
           WHERE type = ${type}
           ORDER BY created_at DESC`
    );
  }

  /** Hard-delete a pending token (dashboard revoke). */
  static async revoke(id: string, type: AuthTokenType): Promise<boolean> {
    const result = await getDb().exec(
      sql`DELETE FROM auth_tokens WHERE id = ${id} AND type = ${type}
          AND used_at IS NULL AND expires_at > ${Date.now()}`
    );
    return result.rowCount > 0;
  }
}
