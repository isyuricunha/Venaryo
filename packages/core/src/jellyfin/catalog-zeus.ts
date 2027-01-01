import { inflateRawSync } from 'node:zlib';

export interface ZeusRelease {
  title: string;
  season: number;
  episode: number;
}

const inRange = (n: unknown, max: number): n is number =>
  typeof n === 'number' && Number.isSafeInteger(n) && n >= 1 && n <= max;

/**
 * The title namespace can describe a single release, not a complete show.
 * Read identity metadata only. Do not fetch/decode provider routes, infer
 * a premiere from the upload timestamp, or treat a poster as an identifier.
 */
export function zeusReleaseFields(id: string): ZeusRelease | undefined {
  const prefix = 'zeusanime2:';
  if (typeof id !== 'string' || !id.startsWith(prefix) || id.length > 8192)
    return;
  const data = id.slice(prefix.length);
  if (!/^[A-Za-z0-9_-]+={0,2}$/.test(data)) return;
  try {
    const compressed = Buffer.from(data, 'base64url');
    const canonical = compressed.toString('base64url');
    if (
      data !== canonical &&
      data !== canonical.padEnd(Math.ceil(canonical.length / 4) * 4, '=')
    )
      return;
    // zlib accepts the first DEFLATE stream even with arbitrary trailing bytes.
    // Its documented info result exposes the actual number of consumed bytes.
    const inflated = inflateRawSync(compressed, {
      maxOutputLength: 32768,
      info: true,
    }) as unknown as { buffer: Buffer; engine: { bytesWritten: number } };
    if (inflated.engine.bytesWritten !== compressed.length) return;
    const payload: unknown = JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(inflated.buffer)
    );
    if (!payload || typeof payload !== 'object' || Array.isArray(payload))
      return;
    const p = payload as Record<string, unknown>;
    if (
      p.v !== 1 ||
      (p.d !== 0 && p.d !== 1) ||
      !inRange(p.s, 1000) ||
      !inRange(p.e, 32767) ||
      typeof p.t !== 'string' ||
      p.t.length > 256 ||
      p.t.trim().length < 3 ||
      /[\p{Cc}\uFFFD]/u.test(p.t)
    )
      return;
    return { title: p.t.trim(), season: p.s, episode: p.e };
  } catch {
    return;
  }
}
