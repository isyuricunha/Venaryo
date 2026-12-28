import { createHash } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';

export interface NikaCatalogFields {
  mal?: number;
  anilist?: number;
  year?: number;
  season: number;
  episode: number;
  /** Equality evidence only. Never treat these hashes as playable identifiers. */
  candidateKeys: readonly string[];
}

const providers = ['homura', 'tomato', 'kulou'] as const;
const record = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);
const integer = (v: unknown, max: number) =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= max;
const positive = (v: unknown) =>
  typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : undefined;
const enumWord = (v: unknown) =>
  v === undefined || v === null || v === ''
    ? ''
    : typeof v === 'string' && /^[A-Za-z][A-Za-z0-9_-]{0,31}$/.test(v)
      ? v
      : undefined;

/**
 * Read public identity fields from a Nika title or episode envelope. Some
 * release cards have a title prefix but carry a single episode and zero IDs.
 * Paths, URLs, candidate sources, posters, tokens and other transport fields
 * are never interpreted or returned. Candidate keys are only local evidence
 * within this provider namespace, not globally authoritative IDs.
 */
export function nikaCatalogFields(id: string): NikaCatalogFields | undefined {
  if (
    typeof id !== 'string' ||
    id.length > 8192 ||
    !/^nikaanimev?2:[A-Za-z0-9_-]+={0,2}$/.test(id)
  )
    return;
  try {
    const payload = JSON.parse(
      inflateRawSync(Buffer.from(id.slice(id.indexOf(':') + 1), 'base64url'), {
        maxOutputLength: 32768,
      }).toString('utf8')
    ) as unknown;
    if (
      !record(payload) ||
      payload.v !== 1 ||
      !integer(payload.s, 1000) ||
      !integer(payload.e, 100000) ||
      [payload.m, payload.a].some(
        (n) => n != null && !integer(n, Number.MAX_SAFE_INTEGER)
      ) ||
      (payload.y != null &&
        payload.y !== 0 &&
        (!integer(payload.y, 2200) || Number(payload.y) < 1870))
    )
      return;
    const candidateKeys = new Set<string>();
    if (record(payload.r))
      for (const provider of providers) {
        const entry = payload.r[provider];
        if (
          !record(entry) ||
          !Array.isArray(entry.candidates) ||
          entry.candidates.length > 32
        )
          continue;
        for (const candidate of entry.candidates) {
          if (!record(candidate)) continue;
          const { id: cid } = candidate;
          if (
            typeof cid !== 'string' ||
            !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/.test(cid)
          )
            continue;
          const type = enumWord(candidate.type);
          const numbering = enumWord(candidate.numbering);
          if (type === undefined || numbering === undefined) continue;
          const key = createHash('sha256')
            .update(JSON.stringify(['nika-v1', provider, cid, type, numbering]))
            .digest('hex');
          candidateKeys.add(key);
        }
      }
    return {
      ...(positive(payload.m) && { mal: Number(payload.m) }),
      ...(positive(payload.a) && { anilist: Number(payload.a) }),
      ...(positive(payload.y) && { year: Number(payload.y) }),
      season: Number(payload.s),
      episode: Number(payload.e),
      candidateKeys: [...candidateKeys].sort(),
    };
  } catch {
    return;
  }
}
