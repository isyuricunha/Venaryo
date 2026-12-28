import { spawn } from 'node:child_process';
import { constants } from 'node:fs';
import {
  access,
  chmod,
  lstat,
  mkdtemp,
  open,
  realpath,
  rename,
  rm,
  stat,
  statfs,
  writeFile,
} from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';

export type HlsDownloadErrorCode =
  | 'invalid-request'
  | 'unsupported-playlist'
  | 'unsafe-uri'
  | 'limit'
  | 'cancelled'
  | 'timeout'
  | 'authorization'
  | 'rate-limit'
  | 'transport-policy'
  | 'transport'
  | 'invalid-media'
  | 'remux'
  | 'verify'
  | 'io'
  | 'cleanup';

/** Fixed error categories only: provider URLs, headers and tool stderr are not retained. */
export class HlsDownloadError extends Error {
  constructor(readonly code: HlsDownloadErrorCode) {
    super(`Finite HLS download: ${code}`);
    this.name = 'HlsDownloadError';
  }
}

export type HlsFetchKind = 'playlist' | 'init' | 'segment';

/**
 * An authorized server transport supplied by the caller. It MUST enforce the
 * current item/profile grant, approved origins, per-hop DNS/IP/TLS policy,
 * redirect and credential scope, and the byte/time limits before reading a
 * response. HTTP authorization/rate limits must remain typed failures.
 * The packager never creates its own network client or passes remote URLs to
 * FFmpeg, and its checks are an additional boundary, not transport authority.
 */
export type VerifiedHlsFetcher = (
  url: URL,
  options: {
    readonly maxBytes: number;
    readonly signal: AbortSignal;
    readonly kind: HlsFetchKind;
  }
) => Promise<{
  readonly body: Uint8Array;
  readonly finalUrl: string;
  readonly contentType?: string;
}>;

export interface HlsDownloadLimits {
  readonly maxSegments: number;
  readonly maxPlaylistBytes: number;
  readonly maxSegmentBytes: number;
  readonly maxTotalBytes: number;
  readonly maxOutputBytes: number;
  readonly maxDurationSeconds: number;
  readonly maxWallTimeMs: number;
  readonly maxRequestMs: number;
  readonly minFreeBytes: number;
}

export interface HlsDownloadProgress {
  readonly phase: 'playlist' | 'segments' | 'remux' | 'verify';
  readonly segmentsDone: number;
  readonly segmentsTotal: number;
  /** Real bytes received, not an estimate from playlist metadata. */
  readonly bytes: number;
}

export interface FiniteHlsDownloadOptions {
  readonly playlistUrl: string;
  /** Exact independently authorized origins. Manifest URLs cannot add origins. */
  readonly authorizedOrigins: readonly string[];
  readonly fetch: VerifiedHlsFetcher;
  /** Pre-created private directory owned by this runtime. */
  readonly tempRoot: string;
  /** Operator-approved absolute executable paths. */
  readonly ffmpegPath: string;
  readonly ffprobePath: string;
  readonly limits: HlsDownloadLimits;
  readonly signal?: AbortSignal;
  readonly onProgress?: (progress: HlsDownloadProgress) => void;
}

/** The caller owns admission/concurrency, authentication, TTL, Range/ETag and disposal. */
export interface FiniteHlsDownloadArtifact {
  readonly path: string;
  readonly size: number;
  readonly durationSeconds: number;
  dispose(): Promise<void>;
}

const MiB = 1024 ** 2;
const GiB = 1024 ** 3;
const MAX_URI = 8192;
const MAX_VARIANTS = 16;
const MAX_ORIGINS = 16;
const MAX_LINES = 32_896;

const fail = (code: HlsDownloadErrorCode): never => {
  throw new HlsDownloadError(code);
};

function boundedInt(value: number, min: number, max: number): boolean {
  return Number.isSafeInteger(value) && value >= min && value <= max;
}

function checkLimits(limits: HlsDownloadLimits): void {
  if (
    !boundedInt(limits.maxSegments, 1, 4096) ||
    !boundedInt(limits.maxPlaylistBytes, 256, 2 * MiB) ||
    !boundedInt(limits.maxSegmentBytes, 512, 128 * MiB) ||
    !boundedInt(limits.maxTotalBytes, 512, 16 * GiB) ||
    !boundedInt(limits.maxOutputBytes, 512, 16 * GiB) ||
    !boundedInt(limits.maxDurationSeconds, 1, 8 * 3600) ||
    !boundedInt(limits.maxWallTimeMs, 1, 3600_000) ||
    !boundedInt(limits.maxRequestMs, 1, 60_000) ||
    !boundedInt(limits.minFreeBytes, 0, 64 * GiB)
  )
    fail('invalid-request');
}

function urlText(value: string, base?: URL): URL {
  if (
    typeof value !== 'string' ||
    !value ||
    value.length > MAX_URI ||
    /[\u0000-\u0020\u007f\\]/u.test(value)
  )
    fail('unsafe-uri');
  let url: URL;
  try {
    url = new URL(value, base);
  } catch {
    return fail('unsafe-uri');
  }
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    !url.hostname ||
    url.username ||
    url.password ||
    url.hash ||
    url.href.length > MAX_URI
  )
    fail('unsafe-uri');
  return url;
}

function originsFor(values: readonly string[]): ReadonlySet<string> {
  if (!values.length || values.length > MAX_ORIGINS) fail('invalid-request');
  const origins = new Set<string>();
  for (const value of values) {
    const url = urlText(value);
    if (value !== url.origin || url.pathname !== '/' || url.search)
      fail('invalid-request');
    origins.add(value);
  }
  if (origins.size !== values.length) fail('invalid-request');
  return origins;
}

function authorizedUrl(
  value: string,
  allowed: ReadonlySet<string>,
  base?: URL
): URL {
  const url = urlText(value, base);
  if (
    !allowed.has(url.origin) ||
    (base?.protocol === 'https:' && url.protocol === 'http:')
  )
    fail('unsafe-uri');
  return url;
}

function headersafeType(contentType?: string): string {
  if (contentType === undefined) return '';
  if (
    typeof contentType !== 'string' ||
    contentType.length > 256 ||
    /[\u0000-\u001f\u007f]/u.test(contentType)
  )
    fail('transport-policy');
  return contentType.split(';', 1)[0].trim().toLowerCase();
}

function playlistType(kind: string): boolean {
  return (
    !kind ||
    kind.includes('mpegurl') ||
    kind === 'text/plain' ||
    kind === 'application/octet-stream'
  );
}

function mediaType(kind: string): boolean {
  return (
    !kind ||
    (!kind.startsWith('text/') &&
      !['json', 'mpegurl', 'dash+xml', 'html', 'xml'].some((k) =>
        kind.includes(k)
      ))
  );
}

/** No lenient split on commas: a quoted CODECS value can contain commas. */
function attributes(text: string): Map<string, string> {
  const out = new Map<string, string>();
  let pos = 0;
  while (pos < text.length) {
    const key = /^[A-Z][A-Z0-9-]*=/.exec(text.slice(pos));
    if (!key) fail('unsupported-playlist');
    const name = key![0].slice(0, -1);
    pos += key![0].length;
    let value: string;
    if (text[pos] === '"') {
      const end = text.indexOf('"', pos + 1);
      if (end < 0) fail('unsupported-playlist');
      value = text.slice(pos + 1, end);
      pos = end + 1;
    } else {
      const match = /^[^,\s"]+/.exec(text.slice(pos));
      if (!match) fail('unsupported-playlist');
      value = match![0];
      pos += value.length;
    }
    if (!value || out.has(name)) fail('unsupported-playlist');
    out.set(name, value);
    if (pos === text.length) break;
    if (text[pos++] !== ',' || pos === text.length)
      fail('unsupported-playlist');
  }
  if (!out.size) fail('unsupported-playlist');
  return out;
}

function positiveDecimal(value: string): number {
  if (!/^[0-9]+(?:\.[0-9]{1,9})?$/.test(value)) fail('unsupported-playlist');
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) fail('unsupported-playlist');
  return n;
}

function nonnegativeInteger(value: string): number {
  if (!/^[0-9]{1,16}$/.test(value)) fail('unsupported-playlist');
  const n = Number(value);
  if (!Number.isSafeInteger(n)) fail('unsupported-playlist');
  return n;
}

function playlistLines(bytes: Uint8Array): string[] {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
      bytes
    );
  } catch {
    return fail('unsupported-playlist');
  }
  // No embedded controls; only CRLF/LF line endings are accepted.
  if (
    /[\u0000-\u0009\u000b\u000c\u000e-\u001f\u007f]/u.test(text) ||
    /\r(?!\n)/.test(text)
  )
    fail('unsupported-playlist');
  const lines = text.replaceAll('\r\n', '\n').split('\n');
  if (
    lines[0] !== '#EXTM3U' ||
    lines.length > MAX_LINES ||
    lines.some((line) => line.length > MAX_URI)
  )
    fail('unsupported-playlist');
  return lines.slice(1);
}

type MediaSegment = { readonly url: URL; readonly duration: number };
type MediaPlaylist = {
  readonly kind: 'media';
  readonly segments: readonly MediaSegment[];
  readonly init?: URL;
  readonly duration: number;
};
type MasterPlaylist = {
  readonly kind: 'master';
  readonly variants: readonly URL[];
};
type ParsedPlaylist = MediaPlaylist | MasterPlaylist;

const masterAttributes = new Set([
  'BANDWIDTH',
  'AVERAGE-BANDWIDTH',
  'CODECS',
  'RESOLUTION',
  'FRAME-RATE',
  'VIDEO-RANGE',
  'CLOSED-CAPTIONS',
  'STABLE-VARIANT-ID',
]);

function parsePlaylist(
  bytes: Uint8Array,
  base: URL,
  allowed: ReadonlySet<string>,
  limits: HlsDownloadLimits
): ParsedPlaylist {
  const segments: MediaSegment[] = [];
  const variants: URL[] = [];
  let duration = 0;
  let pendingDuration: number | undefined;
  let pendingVariant = false;
  let mode: 'master' | 'media' | undefined;
  let init: URL | undefined;
  let ended = false;
  let target: number | undefined;
  let playlistType: 'VOD' | 'EVENT' | undefined;
  let sequence = false;
  let version = false;
  const enter = (kind: 'master' | 'media') => {
    if (mode && mode !== kind) fail('unsupported-playlist');
    mode = kind;
  };

  for (const line of playlistLines(bytes)) {
    if (!line) continue;
    // Ordinary comments cannot supply URLs. EXT tags must be understood and
    // any outstanding URI must be on the next meaningful line.
    if (line.startsWith('#') && !line.startsWith('#EXT')) continue;
    if (ended) fail('unsupported-playlist');
    if (!line.startsWith('#')) {
      const url = authorizedUrl(line, allowed, base);
      if (pendingVariant) {
        variants.push(url);
        pendingVariant = false;
        if (variants.length > MAX_VARIANTS) fail('limit');
      } else if (pendingDuration !== undefined) {
        if (segments.length >= limits.maxSegments) fail('limit');
        duration += pendingDuration;
        if (duration > limits.maxDurationSeconds) fail('limit');
        segments.push({ url, duration: pendingDuration });
        pendingDuration = undefined;
      } else {
        fail('unsupported-playlist');
      }
      continue;
    }
    if (pendingVariant || pendingDuration !== undefined)
      fail('unsupported-playlist');
    if (line.startsWith('#EXT-X-STREAM-INF:')) {
      enter('master');
      const attrs = attributes(line.slice('#EXT-X-STREAM-INF:'.length));
      if (
        [...attrs.keys()].some((key) => !masterAttributes.has(key)) ||
        !attrs.has('BANDWIDTH') ||
        nonnegativeInteger(attrs.get('BANDWIDTH')!) <= 0 ||
        (attrs.has('CLOSED-CAPTIONS') &&
          attrs.get('CLOSED-CAPTIONS') !== 'NONE')
      )
        fail('unsupported-playlist');
      // No alternate AUDIO/VIDEO/SUBTITLES/URI-bearing rendition groups are
      // accepted; selecting a video-only variant would silently lose audio.
      pendingVariant = true;
    } else if (line.startsWith('#EXTINF:')) {
      enter('media');
      const info = line.slice('#EXTINF:'.length);
      const comma = info.indexOf(',');
      if (comma < 0) fail('unsupported-playlist');
      pendingDuration = positiveDecimal(info.slice(0, comma));
      if (pendingDuration > limits.maxDurationSeconds) fail('limit');
    } else if (line === '#EXT-X-ENDLIST') {
      enter('media');
      ended = true;
    } else if (line.startsWith('#EXT-X-MAP:')) {
      enter('media');
      if (init || segments.length) fail('unsupported-playlist');
      const attrs = attributes(line.slice('#EXT-X-MAP:'.length));
      if (attrs.size !== 1 || !attrs.has('URI')) fail('unsupported-playlist');
      init = authorizedUrl(attrs.get('URI')!, allowed, base);
    } else if (line.startsWith('#EXT-X-TARGETDURATION:')) {
      enter('media');
      if (target !== undefined) fail('unsupported-playlist');
      target = nonnegativeInteger(line.slice('#EXT-X-TARGETDURATION:'.length));
      if (!target || target > limits.maxDurationSeconds)
        fail('unsupported-playlist');
    } else if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
      enter('media');
      if (sequence) fail('unsupported-playlist');
      nonnegativeInteger(line.slice('#EXT-X-MEDIA-SEQUENCE:'.length));
      sequence = true;
    } else if (line.startsWith('#EXT-X-PLAYLIST-TYPE:')) {
      enter('media');
      const type = line.slice('#EXT-X-PLAYLIST-TYPE:'.length);
      if (playlistType || (type !== 'VOD' && type !== 'EVENT'))
        fail('unsupported-playlist');
      playlistType = type as 'VOD' | 'EVENT';
    } else if (line.startsWith('#EXT-X-VERSION:')) {
      if (version) fail('unsupported-playlist');
      const n = nonnegativeInteger(line.slice('#EXT-X-VERSION:'.length));
      if (n < 1 || n > 10) fail('unsupported-playlist');
      version = true;
    } else if (line === '#EXT-X-INDEPENDENT-SEGMENTS') {
      // Non-URI-bearing metadata; all retained segments are remuxed locally.
    } else if (line === '#EXT-X-KEY:METHOD=NONE') {
      // Clear signaling only. No key URI, encryption or key acquisition.
      enter('media');
    } else {
      // Explicitly unsupported: key/session-key, DRM, external rendition,
      // BYTERANGE, discontinuity, LL-HLS parts/delta/gap and unknown extensions.
      fail('unsupported-playlist');
    }
  }
  if (pendingVariant || pendingDuration !== undefined)
    fail('unsupported-playlist');
  if (mode === 'master' && variants.length) return { kind: 'master', variants };
  if (
    mode !== 'media' ||
    !ended ||
    !segments.length ||
    target === undefined ||
    // HLS target duration is rounded to the nearest integer.
    segments.some((segment) => Math.round(segment.duration) > target!)
  )
    fail('unsupported-playlist');
  return { kind: 'media', segments, init, duration };
}

function validTransportStream(bytes: Uint8Array): boolean {
  for (const [stride, offset] of [
    [188, 0],
    [192, 4],
  ]) {
    if (bytes.length < stride * 3 || bytes.length % stride) continue;
    let valid = true;
    for (let i = offset; i < bytes.length; i += stride) {
      // Scrambled TS transport is not clear VOD.
      if (bytes[i] !== 0x47 || (bytes[i + 3] & 0xc0) !== 0) {
        valid = false;
        break;
      }
    }
    if (valid) return true;
  }
  return false;
}

/**
 * Bound every top-level box and the encryption-bearing metadata hierarchy.
 * Never inspect mdat payload as box text. An omitted HLS KEY must not turn a
 * protected CENC/PIFF representation into a purported clear download.
 */
function mp4Boxes(bytes: Uint8Array): Set<string> | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const containers = new Set([
    'moov',
    'trak',
    'mdia',
    'minf',
    'stbl',
    'moof',
    'traf',
  ]);
  const protectedBoxes = new Set([
    'pssh',
    'senc',
    'saiz',
    'saio',
    'uuid',
    'encv',
    'enca',
    'encs',
    'enct',
    'sinf',
  ]);
  let count = 0;
  const walk = (
    start: number,
    end: number,
    depth: number
  ): Set<string> | undefined => {
    if (depth > 8 || start > end) return undefined;
    const boxes = new Set<string>();
    let pos = start;
    while (pos < end) {
      if (++count > 4096 || end - pos < 8) return undefined;
      let size = BigInt(view.getUint32(pos));
      const type = String.fromCharCode(...bytes.subarray(pos + 4, pos + 8));
      if (!/^[ -~]{4}$/.test(type) || protectedBoxes.has(type))
        return undefined;
      let header = 8;
      if (size === 1n) {
        if (end - pos < 16) return undefined;
        size = view.getBigUint64(pos + 8);
        header = 16;
      } else if (size === 0n) {
        size = BigInt(end - pos);
      }
      if (size < BigInt(header) || size > BigInt(end - pos)) return undefined;
      const body = pos + header,
        next = pos + Number(size);
      if (containers.has(type) && !walk(body, next, depth + 1))
        return undefined;
      if (type === 'stsd') {
        // FullBox flags and entry_count, then the bounded sample entry boxes.
        if (next - body < 8 || !walk(body + 8, next, depth + 1))
          return undefined;
      }
      boxes.add(type);
      pos = next;
    }
    return boxes;
  };
  return walk(0, bytes.length, 0);
}

function mediaBytes(bytes: Uint8Array, kind: 'ts' | 'init' | 'fragment') {
  if (kind === 'ts') return validTransportStream(bytes);
  const boxes = mp4Boxes(bytes);
  return kind === 'init'
    ? !!boxes?.has('ftyp') && boxes.has('moov')
    : !!boxes?.has('moof') && boxes.has('mdat');
}

async function checkPrivateRoot(path: string): Promise<string> {
  if (!isAbsolute(path)) fail('invalid-request');
  const normal = resolve(path);
  const info = await lstat(normal);
  if (
    !info.isDirectory() ||
    info.isSymbolicLink() ||
    (info.mode & 0o077) !== 0 ||
    (process.getuid !== undefined && info.uid !== process.getuid()) ||
    (await realpath(normal)) !== normal
  )
    fail('invalid-request');
  return normal;
}

async function freeAt(root: string, needed: number): Promise<void> {
  const info = await statfs(root, { bigint: true });
  if (info.bavail * info.bsize < BigInt(needed)) fail('limit');
}

async function executable(path: string) {
  if (!isAbsolute(path)) fail('invalid-request');
  await access(path, constants.X_OK);
  if (!(await stat(path)).isFile()) fail('invalid-request');
}

/** The caller's transport must also honor cancellation. No late result is used. */
async function abortable<T>(
  work: Promise<T>,
  signal: AbortSignal,
  onAbort: () => HlsDownloadError
): Promise<T> {
  if (signal.aborted) {
    // Observe a rejected late fetch instead of creating an unhandled rejection.
    void work.catch(() => undefined);
    throw onAbort();
  }
  let listener: (() => void) | undefined;
  try {
    const stopped = new Promise<never>((_, reject) => {
      listener = () => reject(onAbort());
      signal.addEventListener('abort', listener, { once: true });
    });
    return await Promise.race([work, stopped]);
  } finally {
    if (listener) signal.removeEventListener('abort', listener);
  }
}

/** No shell, remote URL, network protocol, credential-bearing output or inherited proxy env. */
async function localTool(
  tool: string,
  args: readonly string[],
  signal: AbortSignal,
  maxStdout: number,
  error: 'remux' | 'verify',
  aborted: () => HlsDownloadError
): Promise<Buffer> {
  if (signal.aborted) throw aborted();
  return await new Promise<Buffer>((resolvePromise, rejectPromise) => {
    const child = spawn(tool, args, {
      stdio: ['ignore', 'pipe', 'ignore'],
      env: { LANG: 'C', LC_ALL: 'C', PATH: '/usr/bin:/bin' },
      windowsHide: true,
      shell: false,
    });
    const parts: Buffer[] = [];
    let size = 0;
    let excessive = false;
    let interrupted = false;
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      if (!child.killed) child.kill('SIGTERM');
      if (!killTimer) {
        killTimer = setTimeout(() => child.kill('SIGKILL'), 1500);
        killTimer.unref();
      }
    };
    const onAbort = () => {
      interrupted = true;
      stop();
    };
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();
    child.stdout.on('data', (chunk: Buffer) => {
      if (size + chunk.length > maxStdout) {
        excessive = true;
        stop();
      } else if (!excessive) {
        parts.push(chunk);
        size += chunk.length;
      }
    });
    let spawnError = false;
    child.once('error', () => {
      spawnError = true;
    });
    child.once('close', (code) => {
      signal.removeEventListener('abort', onAbort);
      if (killTimer) clearTimeout(killTimer);
      if (interrupted || signal.aborted) rejectPromise(aborted());
      else if (excessive || spawnError || code !== 0)
        rejectPromise(new HlsDownloadError(error));
      else resolvePromise(Buffer.concat(parts));
    });
  });
}

/**
 * Only finite clear VOD with muxed MPEG-TS, or whole fMP4 fragments and one
 * MAP, is supported. Encrypted/live/DRM, byte ranges, separate renditions,
 * nested masters and discontinuities are rejected. Complete local files are
 * remuxed into Matroska and checked for finite video and preservation of
 * all embedded audio/subtitle tracks. This is not
 * a direct URL downloader; admission and artifact delivery are caller-owned.
 */
export async function packageFiniteHlsVod(
  options: FiniteHlsDownloadOptions
): Promise<FiniteHlsDownloadArtifact> {
  const { limits } = options;
  checkLimits(limits);
  const allowed = originsFor(options.authorizedOrigins);
  const entry = authorizedUrl(options.playlistUrl, allowed);
  const deadline = AbortSignal.timeout(limits.maxWallTimeMs);
  const signal = options.signal
    ? AbortSignal.any([options.signal, deadline])
    : deadline;
  const aborted = () =>
    new HlsDownloadError(options.signal?.aborted ? 'cancelled' : 'timeout');
  const checkAbort = () => {
    if (signal.aborted) throw aborted();
  };
  let bytesFetched = 0;
  let bytesReserved = 0;
  let segmentsAttempted = 0;
  let segmentsDone = 0;
  let segmentsTotal = 0;
  let directory: string | undefined;
  const progress = (phase: HlsDownloadProgress['phase']) => {
    try {
      options.onProgress?.({
        phase,
        segmentsDone,
        segmentsTotal,
        bytes: bytesFetched,
      });
    } catch {
      // Progress is descriptive; it cannot authorize/cancel or corrupt a job.
    }
  };
  async function fetchBounded(url: URL, kind: HlsFetchKind) {
    checkAbort();
    const remaining = limits.maxTotalBytes - bytesFetched - bytesReserved;
    const maxBytes = Math.min(
      kind === 'playlist' ? limits.maxPlaylistBytes : limits.maxSegmentBytes,
      remaining
    );
    if (maxBytes <= 0) fail('limit');
    const requestDeadline = AbortSignal.timeout(limits.maxRequestMs);
    const requestSignal = AbortSignal.any([signal, requestDeadline]);
    const requestAbort = () =>
      signal.aborted ? aborted() : new HlsDownloadError('timeout');
    let result: Awaited<ReturnType<VerifiedHlsFetcher>>;
    try {
      result = await abortable(
        Promise.resolve().then(() =>
          options.fetch(new URL(url.href), {
            maxBytes,
            signal: requestSignal,
            kind,
          })
        ),
        requestSignal,
        requestAbort
      );
    } catch (error) {
      if (requestSignal.aborted) throw requestAbort();
      if (error instanceof HlsDownloadError) {
        // An otherwise retryable transport failure does not report its byte
        // count. Reserve the full request budget before allowing a variant
        // fallback, rather than treating the failed request as free.
        if (
          error.code === 'invalid-media' ||
          error.code === 'unsupported-playlist'
        )
          bytesReserved += maxBytes;
        throw error;
      }
      return fail('transport');
    }
    if (requestSignal.aborted) throw requestAbort();
    // Validate the transport scope even when the returned body is unusable:
    // an authorization/policy violation can never become a sibling fallback.
    const finalUrl = authorizedUrl(result.finalUrl, allowed);
    if (url.protocol === 'https:' && finalUrl.protocol === 'http:')
      fail('unsafe-uri');
    const type = headersafeType(result.contentType);
    if (!(result.body instanceof Uint8Array) || !result.body.byteLength)
      fail('invalid-media');
    if (result.body.byteLength > maxBytes) fail('limit');
    // Failed MIME/playlist/media validation still consumed transport bytes.
    // Only confirmed received bytes are emitted as progress.
    bytesFetched += result.body.byteLength;
    if (kind === 'playlist' ? !playlistType(type) : !mediaType(type))
      fail('invalid-media');
    return { bytes: result.body, finalUrl };
  }

  async function cleanupDirectory(): Promise<void> {
    if (!directory) return;
    try {
      await rm(directory, { recursive: true, force: true });
      directory = undefined;
    } catch {
      fail('cleanup');
    }
  }

  async function packageMedia(
    root: string,
    media: MediaPlaylist
  ): Promise<FiniteHlsDownloadArtifact> {
    checkAbort();
    if (media.segments.length > limits.maxSegments - segmentsAttempted)
      fail('limit');
    segmentsDone = 0;
    segmentsTotal = media.segments.length;
    directory = await mkdtemp(join(root, 'finite-hls-'));
    await chmod(directory, 0o700);
    const localFiles: string[] = [];
    const writeMedia = async (name: string, data: Uint8Array) => {
      checkAbort();
      await freeAt(directory!, limits.minFreeBytes + data.byteLength);
      const path = join(directory!, name);
      await writeFile(path, data, { flag: 'wx', mode: 0o600 });
      localFiles.push(path);
    };
    const lines = [
      '#EXTM3U',
      '#EXT-X-VERSION:7',
      '#EXT-X-PLAYLIST-TYPE:VOD',
      '#EXT-X-MEDIA-SEQUENCE:0',
      `#EXT-X-TARGETDURATION:${Math.ceil(Math.max(...media.segments.map((s) => s.duration)))}`,
    ];
    if (media.init) {
      progress('segments');
      const init = (await fetchBounded(media.init, 'init')).bytes;
      if (!mediaBytes(init, 'init')) fail('invalid-media');
      await writeMedia('init.mp4', init);
      lines.push('#EXT-X-MAP:URI="init.mp4"');
    }
    for (const [index, segment] of media.segments.entries()) {
      checkAbort();
      segmentsAttempted++;
      const body = (await fetchBounded(segment.url, 'segment')).bytes;
      if (!mediaBytes(body, media.init ? 'fragment' : 'ts'))
        fail('invalid-media');
      const name = `segment-${String(index).padStart(6, '0')}.${media.init ? 'm4s' : 'ts'}`;
      await writeMedia(name, body);
      lines.push(`#EXTINF:${segment.duration.toFixed(9)},`, name);
      segmentsDone++;
      progress('segments');
    }
    lines.push('#EXT-X-ENDLIST', '');
    const manifest = join(directory, 'input.m3u8');
    await writeFile(manifest, lines.join('\n'), { flag: 'wx', mode: 0o600 });
    localFiles.push(manifest);
    await freeAt(directory, limits.minFreeBytes + limits.maxOutputBytes);
    progress('remux');
    // Probe only the generated local playlist. Preserve embedded tracks, but
    // a genuinely video-only representation is valid.
    const inputEvidence = await localTool(
      options.ffprobePath,
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-protocol_whitelist',
        'file',
        '-allowed_extensions',
        'm3u8,ts,m4s,mp4',
        '-max_alloc',
        String(64 * MiB),
        '-f',
        'hls',
        '-count_packets',
        '-show_entries',
        'stream=codec_type,nb_read_packets',
        '-of',
        'json',
        manifest,
      ],
      signal,
      64 * 1024,
      'verify',
      aborted
    );
    // Count every admitted packet, not just the first probe window. In a copy
    // remux, a finite output with fewer packets is not a complete download,
    // even when its reported duration happens to match the playlist.
    const tracks = (data: Buffer) => {
      let parsed: {
        streams?: { codec_type?: string; nb_read_packets?: string }[];
      };
      try {
        parsed = JSON.parse(data.toString('utf8'));
      } catch {
        return fail('verify');
      }
      if (!Array.isArray(parsed?.streams)) return fail('verify');
      const packets = (type: string) =>
        parsed
          .streams!.filter((stream) => stream.codec_type === type)
          .map((stream) => {
            const count = Number(stream.nb_read_packets);
            if (!Number.isSafeInteger(count) || count <= 0) fail('verify');
            return count;
          })
          .sort((a, b) => a - b);
      return {
        video: packets('video'),
        audio: packets('audio'),
        subtitle: packets('subtitle'),
      };
    };
    const inputTracks = tracks(inputEvidence);
    if (!inputTracks.video.length) fail('invalid-media');
    const partial = join(directory, 'partial.mkv');
    await localTool(
      options.ffmpegPath,
      [
        '-nostdin',
        '-hide_banner',
        '-loglevel',
        'error',
        '-xerror',
        '-n',
        '-protocol_whitelist',
        'file',
        '-allowed_extensions',
        'm3u8,ts,m4s,mp4',
        '-max_alloc',
        String(64 * MiB),
        '-f',
        'hls',
        '-i',
        manifest,
        '-map',
        '0:v',
        '-map',
        '0:a?',
        '-map',
        '0:s?',
        '-c',
        'copy',
        '-f',
        'matroska',
        '-fs',
        String(limits.maxOutputBytes),
        partial,
      ],
      signal,
      0,
      'remux',
      aborted
    );
    checkAbort();
    progress('verify');
    const file = await lstat(partial);
    if (
      !file.isFile() ||
      file.isSymbolicLink() ||
      file.size <= 512 ||
      file.size >= limits.maxOutputBytes
    )
      fail('verify');
    const header = Buffer.alloc(4);
    const handle = await open(partial, 'r');
    try {
      await handle.read(header, 0, header.length, 0);
    } finally {
      await handle.close();
    }
    if (!header.equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))) fail('verify');
    const evidence = await localTool(
      options.ffprobePath,
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-protocol_whitelist',
        'file',
        '-max_alloc',
        String(64 * MiB),
        '-count_packets',
        '-show_entries',
        'stream=codec_type,nb_read_packets:format=duration',
        '-of',
        'json',
        partial,
      ],
      signal,
      64 * 1024,
      'verify',
      aborted
    );
    let meta: {
      streams?: { codec_type?: string }[];
      format?: { duration?: string };
    };
    try {
      meta = JSON.parse(evidence.toString('utf8'));
    } catch {
      return fail('verify');
    }
    const seconds = Number(meta?.format?.duration);
    const tolerance = Math.max(0.75, Math.min(10, media.duration * 0.02));
    const outputTracks = tracks(evidence);
    if (
      JSON.stringify(outputTracks) !== JSON.stringify(inputTracks) ||
      !Number.isFinite(seconds) ||
      seconds <= 0 ||
      Math.abs(seconds - media.duration) > tolerance
    )
      fail('verify');
    checkAbort();
    const ready = join(directory, 'ready.mkv');
    await chmod(partial, 0o600);
    await rename(partial, ready);
    for (const path of localFiles) await rm(path);
    checkAbort();
    const ownedDirectory = directory;
    let disposing: Promise<void> | undefined;
    directory = undefined;
    return {
      path: ready,
      size: file.size,
      durationSeconds: seconds,
      dispose() {
        // Share in-flight cleanup and remember success, but a failed
        // filesystem operation must be retryable by the artifact owner.
        disposing ??= rm(ownedDirectory, {
          recursive: true,
          force: true,
        }).catch((error) => {
          disposing = undefined;
          throw error;
        });
        return disposing;
      },
    };
  }

  try {
    checkAbort();
    const root = await checkPrivateRoot(options.tempRoot);
    await executable(options.ffmpegPath);
    await executable(options.ffprobePath);
    await freeAt(root, limits.minFreeBytes);
    progress('playlist');
    const response = await fetchBounded(entry, 'playlist');
    const playlist = parsePlaylist(
      response.bytes,
      response.finalUrl,
      allowed,
      limits
    );
    if (playlist.kind === 'media') return await packageMedia(root, playlist);

    // Only one master layer, in provider order. A particular representation
    // can be unusable without invalidating its authorized siblings. Never
    // switch after a transport policy, authorization, resource, rate, timeout,
    // cancellation, I/O or tool verification failure. All siblings share the
    // original deadline, byte budget and attempted-segment budget.
    let last: HlsDownloadError | undefined;
    const distinct = new Map(playlist.variants.map((url) => [url.href, url]));
    for (const variant of distinct.values()) {
      checkAbort();
      segmentsDone = 0;
      segmentsTotal = 0;
      progress('playlist');
      try {
        const candidate = await fetchBounded(variant, 'playlist');
        const media = parsePlaylist(
          candidate.bytes,
          candidate.finalUrl,
          allowed,
          limits
        );
        if (media.kind !== 'media') fail('unsupported-playlist');
        return await packageMedia(root, media as MediaPlaylist);
      } catch (error) {
        await cleanupDirectory();
        checkAbort();
        if (
          !(error instanceof HlsDownloadError) ||
          (error.code !== 'unsupported-playlist' &&
            error.code !== 'invalid-media')
        )
          throw error;
        last = error;
      }
    }
    throw last ?? new HlsDownloadError('unsupported-playlist');
  } catch (error) {
    await cleanupDirectory();
    if (signal.aborted) throw aborted();
    if (error instanceof HlsDownloadError) throw error;
    return fail('io');
  }
}
