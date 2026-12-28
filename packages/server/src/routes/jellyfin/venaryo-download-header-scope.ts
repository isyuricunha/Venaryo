import { createHash } from 'node:crypto';
import type { MediaSourceRecord } from '@aiostreams/core';

// These are controlled by the transport, never by the source.
const forbidden = new Set([
  'host',
  'range',
  'if-range',
  'accept-encoding',
  'content-length',
  'transfer-encoding',
  'connection',
  'proxy-connection',
  'proxy-authorization',
  'upgrade',
  'te',
  'trailer',
  'expect',
  'x-venaryo-download-header-scope',
]);

/** The authenticated named download redirect attests the current selected
 * descriptor's origin and exact headers, never client-submitted headers or URL.
 * No provider credential is added to the redirect response. */
export function downloadHeaderScope(
  source: MediaSourceRecord
): string | undefined {
  const target = URL.parse(source.url);
  if (
    !target ||
    !['http:', 'https:'].includes(target.protocol) ||
    target.username ||
    target.password ||
    target.hash ||
    source.notice ||
    source.live ||
    source.requiresResponseHeaders ||
    source.extension.type !== 'http' ||
    source.extension.proxied ||
    source.extension.torrent ||
    source.extension.usenet ||
    source.extension.externalUrl ||
    source.extension.ytId
  )
    return undefined;
  const entries = new Map<string, string>();
  for (const [name, value] of Object.entries(source.requestHeaders ?? {})) {
    const key = name.toLowerCase();
    if (
      !name ||
      /[^!#$%&'*+.^_`|~0-9a-z-]/i.test(name) ||
      typeof value !== 'string' ||
      /[^ -~]/.test(value) ||
      forbidden.has(key) ||
      entries.has(key)
    )
      return undefined;
    entries.set(key, value);
  }
  if (!entries.size) return undefined;
  const hash = createHash('sha256');
  const add = (value: string) => {
    hash.update(String(Buffer.byteLength(value)));
    hash.update('\0');
    hash.update(value);
  };
  add('venaryo-download-header-scope-v1');
  add(target.origin);
  for (const [name, value] of [...entries].sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0
  )) {
    add(name);
    add(value);
  }
  return hash.digest('hex');
}
