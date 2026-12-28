import { createHash, randomBytes } from 'node:crypto';
import {
  constants as fsConstants,
  accessSync,
  statSync,
  createReadStream,
} from 'node:fs';
import { lstat, mkdir, readdir, rm, statfs } from 'node:fs/promises';
import { delimiter, isAbsolute, join } from 'node:path';
import { tmpdir } from 'node:os';
import { pipeline } from 'node:stream/promises';
import { Router, type Request, type Response } from 'express';
import {
  canUseResolvedPublicHttpSource,
  config as appConfig,
  createHttpSourceReader,
  DirectMediaSessionRepository,
  HlsDownloadError,
  HttpSourceError,
  packageFiniteHlsVod,
  readToken,
  type FiniteHlsDownloadArtifact,
  type HlsDownloadProgress,
  type HlsDownloadLimits,
  type HealthSource,
  type MediaSourceRecord,
} from '@aiostreams/core';
import { viewerDenial } from '../../viewer-access.js';
import { discordRestriction } from '../../discord-membership.js';
import { isCommittedConfigurationRevisionCurrent } from './committed-config-revision.js';
import { param, qs, type JellyfinRequestContext } from './context.js';
import { verifyDownloadScope } from './venaryo-download-scope.js';

const GiB = 1024 ** 3;
const limits: HlsDownloadLimits = {
  maxSegments: 4096,
  maxPlaylistBytes: 512 * 1024,
  maxSegmentBytes: 16 * 1024 ** 2,
  maxTotalBytes: 2 * GiB,
  maxOutputBytes: 2 * GiB,
  maxDurationSeconds: 4 * 3600,
  maxWallTimeMs: 15 * 60_000,
  maxRequestMs: 30_000,
  minFreeBytes: 4 * GiB,
};
const IDLE_PREPARING_MS = 60_000;
const IDLE_READY_MS = 20 * 60_000;
const IDLE_FAILED_MS = 60_000;
const ABSOLUTE_JOB_MS = 2 * 3600_000;
const JOB_SWEEP_MS = 10_000;
const MAX_ARTIFACT_READERS = 2;
const STALE_DIR_MS = 3 * 3600_000;
const FORMAT = 'mkv' as const;

type Owner = {
  uuid: string;
  profileId: string;
  userId: string;
  revision: string;
  sessionId: string;
  issuedAt: number;
  tokenHash: string;
};

type Failure =
  | 'unsupported'
  | 'unavailable'
  | 'resource-limit'
  | 'cancelled'
  | 'authorization'
  | 'rate-limit';
type JobState = 'preparing' | 'ready' | 'failed';
type Selection = { itemId: string; sourceId: string; key: string };
type Input = Selection & {
  owner: Owner;
  url: string;
  origin: string;
  headers?: Record<string, string>;
};
type RouteOptions = {
  enabled(): boolean;
  owner(req: Request): Owner | undefined;
  active(owner: Owner): Promise<boolean>;
  validateSelection(
    req: Request,
    owner: Owner,
    selection: Selection
  ): boolean | Promise<boolean>;
  resolve(req: Request, owner: Owner): Promise<Input | undefined>;
  package(
    input: Input,
    signal: AbortSignal,
    progress: (progress: HlsDownloadProgress) => void
  ): Promise<FiniteHlsDownloadArtifact>;
  idlePreparingMs?: number;
  idleReadyMs?: number;
  absoluteJobMs?: number;
  sweepMs?: number;
};
type Job = {
  id: string;
  owner: Owner;
  selection: Selection;
  state: JobState;
  progress?: HlsDownloadProgress;
  error?: Failure;
  artifact?: FiniteHlsDownloadArtifact;
  etag?: string;
  created: number;
  touched: number;
  readers: number;
  controller: AbortController;
  settled: Promise<void>;
  retiring?: Promise<void>;
  cleanupBlocked?: boolean;
};

function executable(path: string): boolean {
  try {
    accessSync(path, fsConstants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function ffprobeExecutable(path: string): string | undefined {
  if (isAbsolute(path)) return executable(path) ? path : undefined;
  if (!/^[a-z0-9][a-z0-9._-]{0,127}$/i.test(path)) return undefined;
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (!isAbsolute(dir)) continue;
    const candidate = join(dir, path);
    if (executable(candidate)) return candidate;
  }
  return undefined;
}

function runtimeOptions() {
  if (process.env.VENARYO_FINITE_HLS_DOWNLOAD_ENABLED !== 'true')
    return undefined;
  const ffmpegPath = appConfig.bootstrap.venaryoPlayback.ffmpegPath;
  const ffprobePath = ffprobeExecutable(appConfig.mediaInfo.ffprobePath);
  if (!isAbsolute(ffmpegPath) || !executable(ffmpegPath) || !ffprobePath)
    return undefined;
  return { ffmpegPath, ffprobePath };
}

export function finiteDownloadEnabled(): boolean {
  return runtimeOptions() !== undefined;
}

/** Current tracked viewer login, never an API-key acting for arbitrary viewers. */
export function finiteDownloadOwner(
  ctx: JellyfinRequestContext | undefined
): Owner | undefined {
  if (!ctx || ctx.apiKey !== null || !ctx.configurationRevision)
    return undefined;
  const payload = readToken(ctx.token);
  if (
    !payload?.s ||
    !Number.isSafeInteger(payload.iat) ||
    payload.iat <= 0 ||
    payload.a ||
    payload.u.toLowerCase() !== ctx.uuid.toLowerCase() ||
    (payload.k ?? '') !== ctx.profile.id
  )
    return undefined;
  return {
    uuid: ctx.uuid,
    profileId: ctx.profile.id,
    userId: ctx.userId,
    // Stable configuration revision, not client-variant memo scope. The
    // native artifact GET may present a different client than the WebView.
    revision: ctx.configurationRevision,
    sessionId: payload.s,
    issuedAt: payload.iat,
    tokenHash: createHash('sha256').update(ctx.token).digest('hex'),
  };
}

function selectionOf(req: Request): Selection | undefined {
  const itemId = param(req, 'itemId').replace(/-/g, '').toLowerCase();
  const sourceId = qs(req, 'MediaSourceId')?.replace(/-/g, '').toLowerCase();
  const key = qs(req, 'VenaryoDownloadKey');
  if (
    !/^[a-f0-9]{32}$/.test(itemId) ||
    !sourceId ||
    !/^[a-f0-9]{32}$/.test(sourceId) ||
    itemId === sourceId ||
    !key ||
    !/^[a-f0-9]{64}$/.test(key)
  )
    return undefined;
  return { itemId, sourceId, key };
}
function sameSelection(a: Selection, b: Selection): boolean {
  return a.itemId === b.itemId && a.sourceId === b.sourceId && a.key === b.key;
}

function sameOwner(a: Owner, b: Owner): boolean {
  return (
    a.uuid === b.uuid &&
    a.profileId === b.profileId &&
    a.userId === b.userId &&
    a.revision === b.revision &&
    a.sessionId === b.sessionId &&
    a.issuedAt === b.issuedAt &&
    a.tokenHash === b.tokenHash
  );
}

export async function isFiniteDownloadOwnerCurrent(
  owner: Owner
): Promise<boolean> {
  try {
    return (
      !viewerDenial(owner.uuid, owner.profileId) &&
      !discordRestriction(owner.uuid, owner.issuedAt) &&
      (await DirectMediaSessionRepository.activeFor(
        owner.sessionId,
        owner.uuid
      )) &&
      (await isCommittedConfigurationRevisionCurrent(
        owner.uuid,
        owner.revision
      ))
    );
  } catch {
    return false;
  }
}

/** Only an already resolved ordinary direct HLS candidate, not a client URL.
 * An HLS catalog source may carry the legacy live type but must be a confirmed
 * non-live movie/episode record; the packager additionally requires ENDLIST. */
export function finiteHlsInput(
  source: MediaSourceRecord,
  owner: Owner
): HealthSource | undefined {
  const target = URL.parse(source.url);
  const headers = source.requestHeaders;
  if (
    !target ||
    !['http:', 'https:'].includes(target.protocol) ||
    target.username ||
    target.password ||
    target.hash ||
    source.notice ||
    source.live ||
    source.requiresResponseHeaders ||
    (source.needs && source.needs !== 'headers') ||
    (source.needs === 'headers' && !Object.keys(headers ?? {}).length) ||
    !['http', 'live'].includes(source.extension.type) ||
    source.extension.proxied !== false ||
    source.extension.service ||
    source.extension.torrent ||
    source.extension.usenet ||
    source.extension.externalUrl ||
    source.extension.ytId ||
    !(
      /^(hls|applehttp|m3u8)$/i.test(source.container ?? '') ||
      /\.m3u8?$/i.test(target.pathname)
    )
  )
    return undefined;
  const input: HealthSource = {
    principalScope: owner.userId,
    credentialScope: 'public-direct',
    url: target.href,
    ...(headers && { headers }),
  };
  return canUseResolvedPublicHttpSource(input, appConfig.bootstrap.baseUrl)
    ? input
    : undefined;
}

export function canPrepareFiniteHls(
  source: MediaSourceRecord,
  ctx: JellyfinRequestContext
): boolean {
  if (!finiteDownloadEnabled()) return false;
  const owner = finiteDownloadOwner(ctx);
  return !!owner && !!finiteHlsInput(source, owner);
}

let rootPromise: Promise<string> | undefined;
/** The directory is dedicated to this feature. Only expired, owned package
 * directories in it are removed, never arbitrary /tmp entries or user files. */
async function privateTempRoot(): Promise<string> {
  if (rootPromise) return rootPromise;
  rootPromise = (async () => {
    const root = join(tmpdir(), 'venaryo-finite-downloads');
    try {
      await mkdir(root, { mode: 0o700 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    const info = await lstat(root);
    if (
      !info.isDirectory() ||
      info.isSymbolicLink() ||
      (info.mode & 0o777) !== 0o700 ||
      (process.getuid && info.uid !== process.getuid())
    )
      throw new HlsDownloadError('io');
    for (const entry of await readdir(root, { withFileTypes: true })) {
      if (
        !entry.isDirectory() ||
        !/^finite-hls-[A-Za-z0-9]{6}$/.test(entry.name)
      )
        continue;
      const path = join(root, entry.name);
      const child = await lstat(path).catch(() => undefined);
      if (
        !child ||
        !child.isDirectory() ||
        child.isSymbolicLink() ||
        child.uid !== info.uid ||
        Date.now() - child.mtimeMs < STALE_DIR_MS
      )
        continue;
      await rm(path, { recursive: true, force: true });
    }
    return root;
  })().catch((error) => {
    rootPromise = undefined;
    throw error;
  });
  return rootPromise;
}

async function packageSource(
  input: Input,
  signal: AbortSignal,
  progress: (p: HlsDownloadProgress) => void
) {
  const executables = runtimeOptions();
  if (!executables) throw new HlsDownloadError('invalid-request');
  const root = await privateTempRoot().catch(() => {
    throw new HlsDownloadError('io');
  });
  const free = await statfs(root, { bigint: true }).catch(() => {
    throw new HlsDownloadError('io');
  });
  if (
    free.bsize * free.bavail <
    BigInt(limits.minFreeBytes + limits.maxTotalBytes + limits.maxOutputBytes)
  )
    throw new HlsDownloadError('limit');
  const reader = createHttpSourceReader([], {
    resolvedPublic: { excludedOrigin: appConfig.bootstrap.baseUrl },
    rejectRedirects: true,
    maxConcurrent: 1,
    timeoutMs: limits.maxRequestMs,
  });
  let artifact: FiniteHlsDownloadArtifact | undefined;
  try {
    artifact = await packageFiniteHlsVod({
      playlistUrl: input.url,
      authorizedOrigins: [input.origin],
      tempRoot: root,
      ...executables,
      limits,
      signal,
      onProgress: progress,
      async fetch(url, request) {
        if (url.origin !== input.origin)
          throw new HlsDownloadError('transport-policy');
        if (!(await isFiniteDownloadOwnerCurrent(input.owner)))
          throw new HlsDownloadError('authorization');
        try {
          return await reader.readFiniteResource(
            {
              principalScope: input.owner.userId,
              credentialScope: 'public-direct',
              url: url.href,
              ...(input.headers && { headers: input.headers }),
            },
            {
              origin: input.origin,
              maxBytes: request.maxBytes,
              signal: request.signal,
            }
          );
        } catch (error) {
          if (error instanceof HttpSourceError) {
            if (error.httpStatus === 429)
              throw new HlsDownloadError('rate-limit');
            if (error.reason === 'access-denied')
              throw new HlsDownloadError('authorization');
            if (error.reason === 'not-authorized')
              throw new HlsDownloadError('transport-policy');
            if (error.reason === 'cancelled')
              throw new HlsDownloadError('cancelled');
            if (error.reason === 'timeout')
              throw new HlsDownloadError('timeout');
            if (error.reason === 'sequential-limit')
              throw new HlsDownloadError('limit');
          }
          throw new HlsDownloadError('transport');
        }
      },
    });
    return artifact;
  } finally {
    try {
      await reader.close();
    } catch {
      // Preserve the typed cleanup failure even if disposing the artifact
      // itself fails. The router must retain the slot when its lease is lost.
      try {
        if (artifact) await artifact.dispose();
      } finally {
        throw new HlsDownloadError('cleanup');
      }
    }
  }
}

function failureOf(error: unknown): Failure {
  if (!(error instanceof HlsDownloadError)) return 'unavailable';
  switch (error.code) {
    case 'unsupported-playlist':
    case 'unsafe-uri':
    case 'invalid-request':
    case 'transport-policy':
      return 'unsupported';
    case 'authorization':
      return 'authorization';
    case 'rate-limit':
      return 'rate-limit';
    case 'limit':
    case 'io':
    case 'cleanup':
      return 'resource-limit';
    case 'cancelled':
      return 'cancelled';
    default:
      return 'unavailable';
  }
}

function jobStatus(job: Job) {
  return {
    Id: job.id,
    State: job.state,
    Format: FORMAT,
    ...(job.progress && { Progress: job.progress }),
    ...(job.error && { Error: job.error }),
    ...(job.state === 'preparing' && { RetryAfterMs: 1000 }),
    ...(job.artifact && {
      Size: job.artifact.size,
      DurationSeconds: job.artifact.durationSeconds,
    }),
  };
}

function getRange(
  value: string,
  size: number
): { start: number; end: number } | undefined {
  const match = /^bytes=([0-9]*)-([0-9]*)$/.exec(value);
  if (!match || (!match[1] && !match[2])) return undefined;
  if (!match[1]) {
    const suffix = Number(match[2]);
    return Number.isSafeInteger(suffix) && suffix > 0
      ? { start: Math.max(0, size - suffix), end: size - 1 }
      : undefined;
  }
  const start = Number(match[1]),
    end = match[2] ? Number(match[2]) : size - 1;
  return Number.isSafeInteger(start) &&
    Number.isSafeInteger(end) &&
    start < size &&
    end >= start
    ? { start, end: Math.min(end, size - 1) }
    : undefined;
}

/** One runtime slot includes preparation, the ready artifact and its cleanup.
 * Every route checks the signed-in owner before revealing state or bytes. */
export function createFiniteDownloadRouter(options: RouteOptions): {
  router: Router;
  close(): Promise<void>;
} {
  const router = Router();
  let job: Job | undefined;
  const idlePreparing = options.idlePreparingMs ?? IDLE_PREPARING_MS;
  const idleReady = options.idleReadyMs ?? IDLE_READY_MS;
  const absolute = options.absoluteJobMs ?? ABSOLUTE_JOB_MS;
  let sweep: NodeJS.Timeout | undefined;
  let sweeping = false;

  function retire(target: Job) {
    if (target.retiring) return target.retiring;
    target.controller.abort();
    // No disposable artifact can be returned if the packager's own cleanup
    // failed. Retain the slot until the dedicated stale sweep on restart.
    if (target.cleanupBlocked) return Promise.resolve();
    target.retiring = target.settled
      .then(async () => {
        // Cancellation can fail inside the packager's cleanup after retire
        // began. Never admit another job until the settled result is known.
        if (target.cleanupBlocked) return;
        if (target.artifact) await target.artifact.dispose();
        if (job === target) {
          job = undefined;
          if (sweep) clearInterval(sweep);
          sweep = undefined;
        }
      })
      .catch(() => {
        // Keep the reserved slot on cleanup failure. A new job cannot fill disk
        // over the old artifact; the dedicated startup stale sweep recovers it.
        target.error = 'resource-limit';
        target.state = 'failed';
        // Known artifacts permit bounded disposal retries. Keep the reserved
        // slot and retry on the next sweep/DELETE, never admit another job first.
        target.retiring = undefined;
        target.touched = Date.now() - IDLE_FAILED_MS;
      });
    return target.retiring;
  }

  async function checkLease() {
    const target = job;
    if (!target || target.retiring || sweeping) return;
    sweeping = true;
    try {
      const now = Date.now();
      const alive = await options.active(target.owner).catch(() => false);
      const ttl =
        target.state === 'preparing'
          ? idlePreparing
          : target.state === 'failed'
            ? Math.min(idleReady, IDLE_FAILED_MS)
            : idleReady;
      if (
        !alive ||
        now - target.created >= absolute ||
        (!target.readers && now - target.touched >= ttl)
      )
        await retire(target);
    } finally {
      sweeping = false;
    }
  }

  async function owned(
    req: Request,
    res: Response
  ): Promise<{ owner: Owner; job: Job } | undefined> {
    const owner = options.owner(req);
    if (!owner) {
      res.status(401).json({ Message: 'Authentication required' });
      return;
    }
    const current = job;
    if (
      !current ||
      current.retiring ||
      paramId(req) !== current.id ||
      !sameOwner(owner, current.owner)
    ) {
      res.status(404).json({ Message: 'Download not found' });
      return;
    }
    if (!(await options.active(owner).catch(() => false))) {
      void retire(current);
      res.status(401).json({ Message: 'Authentication required' });
      return;
    }
    if (
      job !== current ||
      current.retiring ||
      current.controller.signal.aborted
    ) {
      res.status(404).json({ Message: 'Download not found' });
      return;
    }
    current.touched = Date.now();
    return { owner, job: current };
  }

  const safe =
    (handler: (req: Request, res: Response) => Promise<void>) =>
    async (req: Request, res: Response) => {
      res.setHeader('Cache-Control', 'private, no-store');
      try {
        await handler(req, res);
      } catch {
        // Do not propagate provider or filesystem exception text/URLs to
        // the generic handler/logging boundary.
        if (!res.headersSent)
          res.status(503).json({ Message: 'Download unavailable' });
        else res.destroy();
      }
    };

  router.post(
    '/Items/:itemId/VenaryoDownload/Prepare',
    safe(async (req, res) => {
      if (!options.enabled()) {
        res.status(404).json({ Message: 'Download unavailable' });
        return;
      }
      const owner = options.owner(req);
      if (!owner || !(await options.active(owner).catch(() => false))) {
        res.status(401).json({ Message: 'Authentication required' });
        return;
      }
      const selection = selectionOf(req);
      if (
        !selection ||
        !(await options.validateSelection(req, owner, selection))
      ) {
        res.status(404).json({ Message: 'Download not found' });
        return;
      }
      const existing = () => {
        if (!job) return false;
        if (
          !job.retiring &&
          sameOwner(owner, job.owner) &&
          sameSelection(job.selection, selection)
        ) {
          job.touched = Date.now();
          res
            .status(job.state === 'preparing' ? 202 : 200)
            .json(jobStatus(job));
        } else {
          res.setHeader('Retry-After', '5');
          res.status(429).json({ Message: 'Download preparation busy' });
        }
        return true;
      };
      // Idempotent reattachment does not depend on the now-expiring source list.
      if (existing()) return;
      const input = await options.resolve(req, owner);
      if (
        !input ||
        !sameOwner(input.owner, owner) ||
        !sameSelection(input, selection)
      ) {
        res.status(404).json({ Message: 'Download not found' });
        return;
      }
      // Exact resolution may wait on discovery. Recheck the committed
      // authorization before admitting a job after that wait.
      if (!(await options.active(owner).catch(() => false))) {
        res.status(401).json({ Message: 'Authentication required' });
        return;
      }
      // Two requests may resolve concurrently. Only one can claim the slot.
      if (existing()) return;
      const target: Job = {
        id: randomBytes(24).toString('hex'),
        owner,
        selection,
        state: 'preparing',
        created: Date.now(),
        touched: Date.now(),
        readers: 0,
        controller: new AbortController(),
        settled: Promise.resolve(),
      };
      job = target;
      target.settled = (async () => {
        try {
          const artifact = await options.package(
            input,
            target.controller.signal,
            (progress) => {
              if (!target.controller.signal.aborted) target.progress = progress;
            }
          );
          target.artifact = artifact;
          // Strong validator for the completed exact bytes, not upstream metadata.
          const hash = createHash('sha256');
          const stream = createReadStream(artifact.path, {
            signal: target.controller.signal,
          });
          let bytes = 0;
          for await (const chunk of stream) {
            bytes += (chunk as Buffer).length;
            hash.update(chunk as Buffer);
          }
          if (bytes !== artifact.size || bytes <= 0)
            throw new HlsDownloadError('verify');
          if (target.controller.signal.aborted)
            throw new HlsDownloadError('cancelled');
          if (!(await options.active(owner)))
            throw new HlsDownloadError('authorization');
          target.etag = '"' + hash.digest('hex') + '"';
          target.state = 'ready';
        } catch (error) {
          target.state = 'failed';
          target.error =
            error instanceof HlsDownloadError && error.code === 'cleanup'
              ? 'resource-limit'
              : target.controller.signal.aborted
                ? 'cancelled'
                : failureOf(error);
          if (
            error instanceof HlsDownloadError &&
            error.code === 'cleanup' &&
            !target.artifact
          )
            target.cleanupBlocked = true;
          if (target.artifact) {
            try {
              await target.artifact.dispose();
              target.artifact = undefined;
            } catch {
              target.error = 'resource-limit';
            }
          }
        }
        target.touched = Date.now();
      })();
      sweep = setInterval(() => {
        void checkLease();
      }, options.sweepMs ?? JOB_SWEEP_MS);
      sweep.unref();
      res.status(202).json(jobStatus(target));
    })
  );

  router.get(
    '/Venaryo/Downloads/:jobId',
    safe(async (req, res) => {
      const value = await owned(req, res);
      if (value)
        res
          .status(value.job.state === 'preparing' ? 202 : 200)
          .json(jobStatus(value.job));
    })
  );
  router.delete(
    '/Venaryo/Downloads/:jobId',
    safe(async (req, res) => {
      const value = await owned(req, res);
      if (value) {
        void retire(value.job);
        res.status(204).end();
      }
    })
  );

  const file = safe(async (req, res) => {
    const value = await owned(req, res);
    if (!value) return;
    const target = value.job,
      artifact = target.artifact;
    if (target.state !== 'ready' || !artifact || !target.etag) {
      res.status(409).json({ Message: 'Download is not ready' });
      return;
    }
    if (target.readers >= MAX_ARTIFACT_READERS && req.method !== 'HEAD') {
      res.setHeader('Retry-After', '1');
      res.status(429).json({ Message: 'Download transfer busy' });
      return;
    }
    const header = req.get('Range');
    const ifRange = req.get('If-Range');
    const useRange = !!header && (!ifRange || ifRange === target.etag);
    const range = useRange ? getRange(header!, artifact.size) : undefined;
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('ETag', target.etag);
    if (useRange && !range) {
      res.setHeader('Content-Range', 'bytes */' + artifact.size);
      res.status(416).end();
      return;
    }
    const start = range?.start ?? 0,
      end = range?.end ?? artifact.size - 1;
    res.status(range ? 206 : 200);
    res.setHeader('Content-Type', 'video/x-matroska');
    res.setHeader('Content-Length', end - start + 1);
    if (range)
      res.setHeader(
        'Content-Range',
        'bytes ' + start + '-' + end + '/' + artifact.size
      );
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    target.readers++;
    try {
      await pipeline(
        createReadStream(artifact.path, {
          start,
          end,
          signal: target.controller.signal,
        }),
        res
      );
    } finally {
      target.readers--;
      target.touched = Date.now();
    }
  });
  router.head('/Venaryo/Downloads/:jobId/File', file);
  router.get('/Venaryo/Downloads/:jobId/File', file);
  return {
    router,
    close: async () => {
      if (job) await retire(job);
    },
  };
}

function paramId(req: Request): string | undefined {
  const id = req.params.jobId;
  return typeof id === 'string' && /^[a-f0-9]{48}$/.test(id) ? id : undefined;
}

export function finiteDownloadRoutes(
  resolve: (
    req: Request,
    owner: Owner
  ) => Promise<({ source: MediaSourceRecord } & Selection) | undefined>
): Router {
  return createFiniteDownloadRouter({
    enabled: finiteDownloadEnabled,
    owner: (req) => finiteDownloadOwner(req.jf),
    active: isFiniteDownloadOwnerCurrent,
    validateSelection(req, owner, selection) {
      const ticket = qs(req, 'VenaryoDownloadScope');
      return (
        !!ticket &&
        !!verifyDownloadScope(
          appConfig.bootstrap.secretKey,
          {
            uuid: owner.uuid,
            userId: owner.userId,
            itemId: selection.itemId,
            configurationRevision: owner.revision,
          },
          ticket,
          selection.sourceId,
          selection.key
        )
      );
    },
    async resolve(req, owner) {
      const selection = await resolve(req, owner);
      if (!selection) return undefined;
      const source = finiteHlsInput(selection.source, owner);
      if (!source) return undefined;
      return {
        owner,
        itemId: selection.itemId,
        sourceId: selection.sourceId,
        key: selection.key,
        url: source.url,
        origin: new URL(source.url).origin,
        ...(source.headers && { headers: source.headers }),
      };
    },
    package: packageSource,
  }).router;
}
