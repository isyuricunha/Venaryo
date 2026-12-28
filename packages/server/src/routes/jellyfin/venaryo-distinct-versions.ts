import { createHmac } from 'node:crypto';
import type { MediaSourceRecord } from '@aiostreams/core';

/** Canonicalize JSON object order, not URL syntax, headers, arrays or values. */
function exactJson(value: unknown): string {
  if (value === undefined) return 'null';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(exactJson).join(',')}]`;
  return `{${Object.entries(value)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${JSON.stringify(k)}:${exactJson(v)}`)
    .join(',')}}`;
}

/** Only collapse exact equivalent direct HTTP records in an opted-in list.
 * Never rewrite signed URLs, infer equivalence from filename/quality, discard
 * mirrors, or invalidate memo IDs used by other clients or active sessions. */
export function distinctHttpVersions<T extends MediaSourceRecord>(
  versions: T[]
): T[] {
  const seen = new Set<string>();
  return versions.filter((record) => {
    if (
      record.notice ||
      record.live ||
      record.needs ||
      record.requiresResponseHeaders ||
      record.extension.type !== 'http' ||
      record.extension.proxied ||
      !/^https?:\/\//i.test(record.url)
    )
      return true;
    const { msid: _msid, extension, ...facts } = record;
    const { id: _id, index: _index, ...metadata } = extension;
    const key = exactJson({ ...facts, extension: metadata });
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Download-only fingerprint. Ignore the generated slot IDs, not provider facts,
 * URL or headers. HMAC scope binds the opaque key to the current viewer/item.
 * This is an attempt identifier, not an authorization token.
 */
export function downloadVersionKey(
  secret: string,
  scope: readonly string[],
  record: MediaSourceRecord
): string {
  const e = record.extension;
  // The media probe and subtitle enrichment may update a memo between retries.
  // Those mutable observations cannot turn the same delivery into a new
  // attempt. Keep every distinct address/transport/header policy, language
  // and edition claim (not presentation labels or generated slot IDs).
  const descriptor = {
    url: record.url,
    headers: record.requestHeaders,
    requiresResponseHeaders: record.requiresResponseHeaders,
    needs: record.needs,
    type: e.type,
    proxied: e.proxied,
    externalUrl: e.externalUrl,
    torrent: e.torrent,
    usenet: e.usenet,
    ytId: e.ytId,
    languages: e.languages,
    editions: e.editions,
  };
  return createHmac('sha256', secret)
    .update(JSON.stringify(['download-version-v1', ...scope]))
    .update('\0')
    .update(exactJson(descriptor))
    .digest('hex');
}

/** Unlike playback-only projection this handles every identical download
 * descriptor, including header-bearing and proxied records. A different URL,
 * headers, file/transport or compatibility metadata is never collapsed. */
export function distinctDownloadVersions<T extends MediaSourceRecord>(
  versions: T[],
  secret: string,
  scope: readonly string[]
): { records: T[]; keys: Map<T, string> } {
  const seen = new Set<string>();
  const keys = new Map<T, string>();
  const records = versions.filter((record) => {
    if (record.notice || record.live) return true;
    const key = downloadVersionKey(secret, scope, record);
    if (seen.has(key)) return false;
    seen.add(key);
    keys.set(record, key);
    return true;
  });
  return { records, keys };
}
