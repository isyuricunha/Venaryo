import { plural, t } from '@lingui/core/macro';
import React from 'react';
import { toast } from 'sonner';
import {
  ConnectionError,
  JellyfinError,
  type JellyfinClient,
} from '@/lib/jellyfin/client';
import { currentHost } from '@/lib/hosts';
import { playableSources } from '@/lib/playback/sources';
import { closePlayback, playbackNow, titleOf } from '@/lib/playback/session';
import { requiredHeaders } from '@/lib/playback/stream';
import { requestItem } from '@/lib/jellyfin/queries';
import { requestPlaybackInfo } from '@/lib/jellyfin/playback-info';
import {
  DOWNLOAD_ATTEMPT_LIMIT,
  DOWNLOAD_LOOKUP_MS,
  downloadAttempt,
  downloadFailureDetail,
  restartDownloadAttempt,
  nextDownloadSource,
  sourceDownloadFailed,
  sourceDownloadFailure,
  localDownloadFailure,
  retiredDownloadJobs,
  legacyDownloadAttempt,
  type SourceDownloadFailure,
  sourceKey,
  retireFailedAttempt,
  failedRetirementPatch,
  sourceAlias,
  promoteDownloadBatches,
} from './failover';
import { useSession } from '@/lib/jellyfin/session';
import { useFeature } from '@/lib/jellyfin/server-info';
import { onSettingsChange, settings } from '@/lib/settings';
import { pickable } from '@/lib/format';
import type {
  BaseItemDto,
  BaseItemDtoQueryResult,
  SourceInfo,
} from '@/lib/jellyfin/types';
import { useLatest } from '@/hooks/use-latest';
import { hostJob, versionDetails } from './files';
import { downloadSelection } from './selection';
import {
  HLS_PREPARATION_MS,
  HLS_PREPARE_REQUEST_MS,
  hlsDownload,
  HlsArtifactExpired,
  nativeHlsExpiry,
  refreshExpiredHls,
  refreshedHlsAttempt,
  refreshedHlsSource,
  hlsSourceError,
  hlsDelay,
  preparationOf,
  validHlsId,
  waitForHlsArtifact,
  type HlsError,
  type HlsPreparation,
  type HlsReply,
} from './hls-prepare';
import {
  addDownloads,
  allDownloads,
  deleteDownloads,
  loaded,
  setFolder,
  setProgress,
  updateDownloads,
  useDownloadList,
} from './store';
import type { Download, DownloadsHost, HostEvent } from './types';

export type { Download, DownloadState, DownloadsHost } from './types';
export { useDownloadFolder, useDownloadList, useDownloadSpeeds } from './store';

/** States the host owns once it has the files. */
const HOSTED = new Set(['queued', 'downloading', 'paused', 'failed', 'done']);

export function downloadsHost(): DownloadsHost | null {
  return currentHost().downloads ?? null;
}

/** Whether this device can start downloads that the server allows the user. */
export function useMayDownload(): boolean {
  const { user } = useSession();
  return !!downloadsHost() && user.Policy?.EnableContentDownloading !== false;
}

const downloadSupport = () => ({
  headers: !!downloadsHost()?.headers,
  youtube: false,
  torrent: !!downloadsHost()?.torrents && !!currentHost().streams?.torrent,
  usenet: !!downloadsHost()?.usenet && !!currentHost().streams?.usenet,
});

/** Whether a download can fetch the version; a YouTube one has no address to fetch. */
export function downloadable(source: SourceInfo): boolean {
  const support = downloadSupport();
  return (
    !!downloadsHost() &&
    !!source.Id &&
    !source.VenaryoRequiresMediation &&
    !source.IsInfiniteStream &&
    !source.aiostreams?.externalUrl &&
    (hlsDownload(source)
      ? !downloadsHost()?.handsOff
      : !source.VenaryoDownloadFormat &&
        !/^(hls|m3u8|dash|mpd)$/i.test(source.Container ?? '') &&
        !/\.(?:m3u8|mpd)(?:$|[?#])/i.test(source.Path ?? '')) &&
    !source.aiostreams?.ytId &&
    (support.torrent || !source.aiostreams?.torrent) &&
    (support.usenet || !source.aiostreams?.usenet) &&
    (hlsDownload(source) || support.headers || !requiredHeaders(source))
  );
}

function newId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) =>
    b.toString(16).padStart(2, '0')
  ).join('');
}

/** Localize only fixed native failure classifications; never provider bodies. */
function localizedSourceFailure(reason: SourceDownloadFailure): string {
  switch (reason.kind) {
    case 'http': {
      const status = reason.status;
      return t`The source returned HTTP ${status}`;
    }
    case 'denied':
      return t`The source denied access (HTTP 403)`;
    case 'non-media':
      return t`The source did not return downloadable video`;
    case 'incomplete':
      return t`The source response was incomplete`;
    case 'range':
      return t`The source returned an invalid byte range`;
    case 'timeout':
      return t`The source timed out`;
    case 'disconnect':
      return t`The source disconnected`;
    case 'invalid-media':
      return t`The source returned invalid video data`;
    case 'redirect':
      return t`The source returned an invalid redirect`;
    case 'redirect-limit':
      return t`The source redirected too many times`;
    case 'header-scope':
      return t`The source headers could not be verified safely`;
    case 'hls-unsupported':
      return hlsPreparationError('unsupported');
    case 'hls-unavailable':
      return hlsPreparationError('unavailable');
    case 'hls-timeout':
      return hlsPreparationError('timeout');
  }
}

function nativeFailureText(
  error: string | null | undefined
): string | undefined {
  const known = sourceDownloadFailure(error);
  if (known) return localizedSourceFailure(known);
  const local = localDownloadFailure(error);
  switch (local?.kind) {
    case 'http': {
      const status = local.status;
      return t`The download server returned HTTP ${status}`;
    }
    case 'busy':
      return t`The server is busy. Try again shortly.`;
    case 'storage':
      return t`The device could not save the download. Check the storage and permissions.`;
    case 'admission':
      return t`The app rejected the download request. Try again.`;
    case 'unsupported':
      return t`This app cannot download this type of source`;
    case 'unknown':
      return t`The download failed. Try again.`;
    default:
      return undefined;
  }
}

function versionOf(source: SourceInfo): Download['version'] {
  return {
    id: source.Id!,
    label: source.aiostreams?.name || source.Name || t`Version`,
    size: source.Size ?? source.aiostreams?.size,
  };
}

const seriesCache = new Map<string, Promise<BaseItemDto>>();
const staging = new Set<string>();
const retiring = new Set<string>();
const deferredRetirementState = new Set<string>();

/** Pause/resume may change the optimistic row while its prior native job is
 * being retired. Do not durably write that row ahead of the retirement. */
function saveDownloadState(id: string): boolean {
  if (!retiring.has(id)) return true;
  deferredRetirementState.add(id);
  return false;
}

function finishRetirement(id: string) {
  retiring.delete(id);
  void updateDownloads([{ id, patch: {} }], deferredRetirementState.delete(id));
}

function seriesOf(
  client: JellyfinClient,
  userId: string,
  item: BaseItemDto,
  signal?: AbortSignal
): Promise<BaseItemDto | undefined> {
  if (item.Type !== 'Episode' || !item.SeriesId)
    return Promise.resolve(undefined);
  const key = JSON.stringify([client.base, userId, item.SeriesId]);
  let pending = seriesCache.get(key);
  if (!pending) {
    pending = requestItem(client, userId, item.SeriesId, signal);
    pending.catch(() => seriesCache.delete(key));
    seriesCache.set(key, pending);
  }
  return pending.catch(() => undefined);
}

/** Subtitles in their own format: styled ones stay ASS, the rest become SRT. */
const DOWNLOAD_PROFILE = {
  DirectPlayProfiles: [{ Type: 'Video' }],
  SubtitleProfiles: [
    { Format: 'ass', Method: 'External' },
    { Format: 'srt', Method: 'External' },
  ],
};

/** Hands over a fresh authorized version as a distinct native attempt. */
async function place(
  client: JellyfinClient,
  download: Download,
  source: SourceInfo,
  current: () => boolean,
  signal: AbortSignal,
  preparedHlsId?: string
): Promise<boolean> {
  if (!current() || !downloadable(source)) return false;
  if (hlsDownload(source) !== !!preparedHlsId) return false;
  const host = downloadsHost();
  if (!host) return false;
  const failover = download.failover ?? downloadAttempt();
  const id = host.handsOff ? download.id : newId();
  const series = await seriesOf(client, download.userId, download.item, signal);
  if (signal.aborted) throw Error('lookup interrupted');
  if (!current()) return false;
  const { job, subtitleStreams } = hostJob(
    client,
    id,
    download.item,
    series,
    source,
    {
      subtitles: settings.downloads.subtitles.read(),
      isolated: !host.handsOff,
      preparedHlsId,
    }
  );
  staging.add(job.id);
  const saved = await updateDownloads([
    {
      id: download.id,
      patch: {
        state: host.handsOff ? 'sent' : 'queued',
        version: versionOf(source),
        job,
        source: versionDetails(
          preparedHlsId ? { ...source, Container: 'mkv' } : source
        ),
        preparation: undefined,
        artifactId: preparedHlsId,
        hlsRenewed: preparedHlsId ? download.hlsRenewed : undefined,
        subtitleStreams,
        bytes: 0,
        total: undefined,
        local: undefined,
        error: undefined,
        failover: {
          ...failover,
          lookupErrors: 0,
          refreshOnRetry: undefined,
          terminalSourceError: undefined,
          terminalAdmissionRejected: undefined,
          tried: preparedHlsId
            ? failover.tried
            : [...failover.tried, sourceKey(source)],
          triedAliases: preparedHlsId
            ? failover.triedAliases
            : [...(failover.triedAliases ?? []), sourceAlias(source)],
        },
      },
    },
  ]);
  // The native command is sent only after the attempt identity is durable.
  // This avoids retrying a previously retired source when the WebView restarts.
  try {
    if (!saved) {
      await updateDownloads([
        {
          id: download.id,
          patch: {
            state: 'failed',
            job: undefined,
            artifactId: undefined,
            error: t`Could not save the download queue`,
          },
        },
      ]);
      return false;
    }
    const latest = allDownloads().find((d) => d.id === download.id);
    if (
      !current() ||
      latest?.job?.id !== job.id ||
      !['queued', 'sent'].includes(latest.state)
    ) {
      if (preparedHlsId && latest?.job?.id === job.id) {
        // A pause, sign-out, or profile switch overtook the durable handoff.
        // No native work was sent. Restore the preparation for a fresh lease
        // rather than leave a queued file that points at a disposed artifact.
        await updateDownloads([
          {
            id: download.id,
            patch: {
              state: latest.state === 'paused' ? 'paused' : 'preparing',
              job: undefined,
              artifactId: undefined,
              preparation: download.preparation,
            },
          },
        ]);
      }
      return false;
    }
    try {
      host.add([job]);
      return true;
    } catch (error) {
      if (!preparedHlsId) throw error;
      await updateDownloads([
        {
          id: download.id,
          patch: {
            state: 'failed',
            job: undefined,
            artifactId: undefined,
            error: t`The app rejected the download request. Try again.`,
          },
        },
      ]);
      return false;
    }
  } finally {
    staging.delete(job.id);
  }
}

/** Keep server packaging distinct from native file transfer. Every request
 * has a bounded socket time and the whole preparation has its own deadline. */
async function boundedHlsCall<T>(
  signal: AbortSignal,
  request: (signal: AbortSignal) => Promise<T>,
  timeout = HLS_PREPARE_REQUEST_MS
): Promise<T> {
  if (signal.aborted) throw signal.reason;
  const child = new AbortController();
  const cancel = () => child.abort(signal.reason);
  const timer = setTimeout(() => child.abort(), timeout);
  signal.addEventListener('abort', cancel, { once: true });
  try {
    return await request(child.signal);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', cancel);
  }
}

async function releaseHlsArtifact(
  client: JellyfinClient,
  id: string | undefined
) {
  if (!validHlsId(id)) return;
  try {
    await boundedHlsCall(
      new AbortController().signal,
      (signal) =>
        client.request('DELETE', `/Venaryo/Downloads/${id}`, {
          keepalive: true,
          connectivity: false,
          signal,
        }),
      5000
    );
  } catch {
    // The server lease also expires abandoned or already-disposed artifacts.
  }
}

function hlsPreparationError(
  error: HlsError | 'invalid' | 'timeout' | 'queue-save'
): string {
  switch (error) {
    case 'unsupported':
      return t`This source cannot be prepared for offline viewing`;
    case 'unavailable':
      return t`The source failed while preparing the offline video`;
    case 'authorization':
      return t`The offline video could not be authorized. Sign in again.`;
    case 'rate-limit':
      return t`The server is busy preparing another download. Try again.`;
    case 'resource-limit':
      return t`The server cannot prepare this file within its resource limits`;
    case 'cancelled':
      return t`Video preparation was cancelled. Try again.`;
    case 'timeout':
      return t`Video preparation timed out`;
    case 'invalid':
      return t`The server did not return a valid offline video`;
    case 'queue-save':
      return t`Could not save the download queue`;
  }
}

async function prepareAndPlace(
  client: JellyfinClient,
  download: Download,
  source: SourceInfo,
  current: () => boolean,
  signal: AbortSignal,
  refreshVersions: boolean
) {
  let preparation: HlsPreparation | undefined = download.preparation;
  let ownedId = preparation?.id;
  let handedOff = false;
  let waitingForSlot = false;
  let timedOut = false;
  const initial = !preparation;
  if (!current()) return;
  if (initial) {
    preparation = preparationOf(source);
    if (!preparation) return;
    const attempt = download.failover ?? downloadAttempt();
    const saved = await updateDownloads([
      {
        id: download.id,
        patch: {
          state: 'preparing',
          preparation,
          hlsRenewed: undefined,
          source: versionDetails(source),
          version: versionOf(source),
          error: undefined,
          bytes: 0,
          total: undefined,
          failover: {
            ...attempt,
            tried: [...attempt.tried, sourceKey(source)],
            triedAliases: [
              ...(attempt.triedAliases ?? []),
              sourceAlias(source),
            ],
            refreshOnRetry: undefined,
            terminalSourceError: undefined,
            terminalAdmissionRejected: undefined,
            lookupErrors: 0,
          },
        },
      },
    ]);
    if (!saved) {
      await updateDownloads([
        {
          id: download.id,
          patch: {
            ...download,
            preparation: undefined,
            artifactId: undefined,
            state: 'failed',
            error: t`Could not save the download queue`,
          },
        },
      ]);
      return;
    }
  }
  if (!preparation || !current()) return;
  let selected = preparation.selection;
  if (
    selected.MediaSourceId !== source.Id ||
    selected.VenaryoDownloadKey !== source.VenaryoDownloadKey ||
    !source.Id ||
    !download.item.Id
  ) {
    await updateDownloads([
      {
        id: download.id,
        patch: {
          state: 'failed',
          preparation: undefined,
          error: hlsPreparationError('invalid'),
        },
      },
    ]);
    return;
  }
  const deadline = new AbortController();
  const cancel = () => deadline.abort(signal.reason);
  signal.addEventListener('abort', cancel, { once: true });
  if (signal.aborted) cancel();
  const remaining = Math.min(
    HLS_PREPARATION_MS,
    preparation.startedAt + HLS_PREPARATION_MS - Date.now()
  );
  const expiredBeforeStart = remaining <= 0;
  if (expiredBeforeStart) deadline.abort();
  const timer = setTimeout(
    () => {
      timedOut = true;
      deadline.abort();
    },
    Math.max(1, remaining)
  );
  const alive = () => current() && !deadline.signal.aborted;
  const request = async (
    method: 'GET' | 'POST',
    path: string,
    query?: HlsPreparation['selection']
  ): Promise<unknown> => {
    let transientRetry = false;
    while (alive()) {
      try {
        const answer = await boundedHlsCall(deadline.signal, (requestSignal) =>
          client.request<unknown>(method, path, {
            query,
            purpose: 'download',
            connectivity: false,
            signal: requestSignal,
          })
        );
        waitingForSlot = false;
        return answer;
      } catch (error) {
        // POST is idempotent for this exact authenticated selection. A lost
        // response may be retried once without allocating a different job.
        if (
          alive() &&
          !transientRetry &&
          (error instanceof ConnectionError ||
            (error instanceof Error && error.name === 'AbortError'))
        ) {
          transientRetry = true;
          await hlsDelay(1000, deadline.signal);
          continue;
        }
        if (
          !(error instanceof JellyfinError) ||
          error.status !== 429 ||
          !alive()
        )
          throw error;
        // A global server packaging slot is not a source failure. Wait for the
        // bounded Retry-After and try this same exact selection, not another.
        waitingForSlot = true;
        await hlsDelay(
          Math.min(30_000, Math.max(1000, error.retryAfterMs ?? 5000)),
          deadline.signal
        );
      }
    }
    throw Error('HLS preparation interrupted');
  };
  let saveFailed = false;
  let refreshMiss = false;
  let expired = false;
  let resultError: HlsError | 'invalid' | 'timeout' | 'queue-save' | undefined;
  try {
    if (expiredBeforeStart) throw new HlsArtifactExpired();
    if (preparation.refresh) {
      const info = await boundedHlsCall(
        deadline.signal,
        (refreshSignal) =>
          requestPlaybackInfo(client, download.userId, download.item.Id!, {
            profile: DOWNLOAD_PROFILE,
            support: downloadSupport(),
            purpose: 'download',
            distinctHttpVersions: true,
            ...(refreshVersions && { refresh: true }),
            signal: refreshSignal,
          }),
        DOWNLOAD_LOOKUP_MS
      );
      if (!alive()) return;
      const fresh = refreshedHlsSource(
        playableSources(info),
        source,
        download.item.Id!,
        downloadable,
        download.failover
      );
      if (!fresh) {
        refreshMiss = true;
        throw Error('missing renewed source');
      }
      source = fresh;
      selected = downloadSelection(fresh);
      preparation = { startedAt: preparation.startedAt, selection: selected };
      const latest = allDownloads().find((d) => d.id === download.id);
      if (!latest || !alive()) return;
      const saved = await updateDownloads([
        {
          id: download.id,
          patch: {
            preparation,
            source: versionDetails(fresh),
            version: versionOf(fresh),
            failover: refreshedHlsAttempt(
              latest.failover ?? downloadAttempt(),
              fresh
            ),
          },
        },
      ]);
      if (!saved) {
        saveFailed = true;
        throw Error('could not save renewed source');
      }
      if (!alive()) return;
    }
    const result = await waitForHlsArtifact(
      {
        start: () =>
          request(
            'POST',
            `/Items/${encodeURIComponent(download.item.Id!)}/VenaryoDownload/Prepare`,
            selected
          ),
        status: async (id) => {
          try {
            return await request('GET', `/Venaryo/Downloads/${id}`);
          } catch (e) {
            if (e instanceof JellyfinError && e.status === 404)
              return undefined;
            throw e;
          }
        },
      },
      ownedId,
      deadline.signal,
      alive,
      async (reply: HlsReply) => {
        const changedId = ownedId !== reply.Id;
        ownedId = reply.Id;
        preparation = {
          ...preparation!,
          id: reply.Id,
          progress: reply.Progress,
        };
        if (alive()) {
          const saved = await updateDownloads(
            [{ id: download.id, patch: { preparation } }],
            changedId
          );
          if (!saved) {
            saveFailed = true;
            throw Error('could not save preparation');
          }
        }
      }
    );
    if (!alive()) {
      if (timedOut) throw Error('HLS preparation deadline');
      return;
    }
    if (result.State === 'failed') {
      resultError = result.Error ?? 'invalid';
    } else if (result.State === 'ready') {
      const latest = allDownloads().find((d) => d.id === download.id);
      if (latest && alive())
        handedOff = await place(
          client,
          latest,
          source,
          alive,
          deadline.signal,
          result.Id
        );
      else return;
      if (!handedOff && alive()) resultError = 'invalid';
    }
  } catch (error) {
    if (signal.aborted || !current()) return;
    if (saveFailed) resultError = 'queue-save';
    else if (refreshMiss) resultError = 'unavailable';
    else if (
      error instanceof HlsArtifactExpired ||
      (error instanceof JellyfinError && error.status === 404)
    )
      expired = true;
    else if (timedOut) resultError = waitingForSlot ? 'rate-limit' : 'timeout';
    else if (
      error instanceof JellyfinError &&
      [401, 403].includes(error.status)
    )
      resultError = 'authorization';
    else if (error instanceof JellyfinError && error.status === 429)
      resultError = 'rate-limit';
    else resultError = 'invalid';
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', cancel);
    if (!handedOff) await releaseHlsArtifact(client, ownedId);
  }
  if (!current()) return;
  const latest = allDownloads().find((d) => d.id === download.id);
  if (!latest || latest.state !== 'preparing') return;
  if (expired) {
    const renewed = refreshExpiredHls(latest);
    if (renewed) {
      const saved = await updateDownloads([
        { id: download.id, patch: renewed },
      ]);
      if (saved) return;
      resultError = 'queue-save';
    } else resultError = 'unavailable';
  }
  if (!resultError) return;
  const attempt = latest.failover ?? downloadAttempt();
  // Only authenticated, explicit source-specific packaging failures justify
  // a different candidate. First-party auth, capacity and cancellation do not.
  const sourceError = hlsSourceError(resultError);
  const exhausted = attempt.tried.length >= DOWNLOAD_ATTEMPT_LIMIT;
  const next = !!sourceError && !exhausted;
  await updateDownloads([
    {
      id: download.id,
      patch: {
        state: next ? 'finding' : 'failed',
        preparation: undefined,
        ...(next && { hlsRenewed: undefined }),
        version: next ? undefined : latest.version,
        source: next ? undefined : latest.source,
        bytes: 0,
        total: undefined,
        error: next
          ? undefined
          : sourceError && exhausted
            ? downloadFailureDetail(
                t`No download source succeeded after 12 attempts`,
                sourceError,
                attempt.firstSourceError ?? attempt.lastSourceError,
                localizedSourceFailure
              )
            : hlsPreparationError(resultError),
        failover: sourceError
          ? {
              ...attempt,
              firstSourceError:
                attempt.firstSourceError ??
                attempt.lastSourceError ??
                sourceError,
              lastSourceError: sourceError,
              ...(exhausted && { exhausted: true }),
            }
          : attempt,
      },
    },
  ]);
}

/** The rest of a batch follows its leader's binge group, or none if it has none. */
function release(download: Download, group: string | null) {
  if (!download.leader || !download.batch) return;
  updateDownloads(
    allDownloads()
      .filter((d) => d.batch === download.batch && d.id !== download.id)
      .map((d) => ({ id: d.id, patch: { group } }))
  );
}

/**
 * Adds downloads for items not already saved or on the way. `version` is the
 * first item's pick, whose binge group the rest follow; without one, each
 * takes the first version, then the first item's group.
 */
export function useAddDownloads() {
  const { client, user } = useSession();
  return React.useCallback(
    async (items: BaseItemDto[], version?: SourceInfo) => {
      if (user.Policy?.EnableContentDownloading === false || !downloadsHost())
        return;
      const taken = new Set(
        allDownloads()
          .filter((d) => d.base === client.base && d.userId === user.Id)
          .map((d) => d.item.Id)
      );
      const fresh = items.filter((item) => !taken.has(item.Id));
      if (!fresh.length) {
        toast(t`Already downloaded or on the way`);
        return;
      }
      const batch = fresh.length > 1 ? newId() : undefined;
      const group = version
        ? (version.aiostreams?.bingeGroup ?? null)
        : undefined;
      const added: Download[] = fresh.map((item, i) => ({
        id: newId(),
        base: client.base,
        userId: user.Id!,
        item,
        batch,
        leader: i === 0 || undefined,
        group: i === 0 ? null : group,
        version: i === 0 && version ? versionOf(version) : undefined,
        failover:
          i === 0 && version
            ? {
                ...downloadAttempt(),
                requested: sourceKey(version),
                requestedAlias: sourceAlias(version),
              }
            : downloadAttempt(),
        state: 'finding',
        bytes: 0,
        addedAt: Date.now() + i,
      }));
      addDownloads(added);
      const count = added.length;
      toast.success(
        plural(count, {
          one: 'Download added',
          other: '# downloads added',
        })
      );
      // Both manual picks and automatic batch members are resolved by the same runner.
    },
    [client, user.Id, user.Policy?.EnableContentDownloading]
  );
}

export function pauseDownload(
  download: Download,
  client?: JellyfinClient
): void {
  void updateDownloads(
    [{ id: download.id, patch: { state: 'paused' } }],
    saveDownloadState(download.id)
  );
  if (download.job) downloadsHost()?.control(download.job.id, 'pause');
  else if (client?.base === download.base)
    void releaseHlsArtifact(client, download.preparation?.id);
}

export function resumeDownload(download: Download): void {
  if (download.job) {
    void updateDownloads(
      [
        {
          id: download.id,
          patch: { state: 'queued', retirementError: undefined },
        },
      ],
      saveDownloadState(download.id)
    );
    downloadsHost()?.control(download.job.id, 'resume');
    downloadsHost()?.control(download.job.id, 'retry');
    downloadsHost()?.list();
  } else
    void updateDownloads(
      [
        {
          id: download.id,
          patch: download.preparation
            ? {
                state: 'preparing',
                preparation: { ...download.preparation, startedAt: Date.now() },
              }
            : { state: 'finding' },
        },
      ],
      saveDownloadState(download.id)
    );
}

/** Starts a fresh bounded search after exhaustion, or retries a native job. */
export function retryDownload(
  download: Download,
  client?: JellyfinClient
): void {
  const latest = allDownloads().find((d) => d.id === download.id);
  if (
    !latest ||
    !['failed', 'needs-version'].includes(latest.state) ||
    retiring.has(latest.id)
  )
    return;
  const host = downloadsHost();
  const restart =
    (latest.job &&
      nativeHlsExpiry(
        latest,
        {
          id: latest.job.id,
          state: 'failed',
          error: latest.retirementError ?? latest.failover?.terminalSourceError,
        },
        true
      )) ??
    restartDownloadAttempt(latest);
  if (restart) {
    // Persist the new cycle and old job retirement before discarding partials.
    // The runner must not start the new cycle until that write is complete.
    retiring.add(latest.id);
    void updateDownloads([{ id: latest.id, patch: restart }])
      .then((saved) => {
        if (saved) {
          if (latest.job) host?.remove(latest.job.id, true);
          if (client?.base === latest.base) {
            void releaseHlsArtifact(client, latest.preparation?.id);
            void releaseHlsArtifact(client, latest.artifactId);
          }
        } else {
          const rollback = failedRetirementPatch(
            latest,
            restart,
            allDownloads().find((entry) => entry.id === latest.id),
            t`Could not save the download queue`,
            latest.retirementError ?? latest.failover?.terminalSourceError
          );
          if (rollback)
            return updateDownloads([{ id: latest.id, patch: rollback }]);
        }
      })
      .finally(() => {
        finishRetirement(latest.id);
      });
  } else if (latest.job) {
    host?.control(latest.job.id, 'retry');
    // If the native queue was cleared, re-register only after an explicit retry.
    host?.add([latest.job]);
  }
}

/** `files` also deletes what it saved, which the mini player may be playing. */
export function removeDownloads(
  downloads: Download[],
  files: boolean,
  client?: JellyfinClient
): void {
  const now = titleOf(playbackNow());
  if (
    files &&
    now &&
    downloads.some(
      (d) =>
        d.item?.Id === now.itemId &&
        (!now.sourceId || d.source?.Id === now.sourceId)
    )
  )
    closePlayback();
  for (const d of downloads) {
    if (client?.base === d.base) {
      void releaseHlsArtifact(client, d.preparation?.id);
      void releaseHlsArtifact(client, d.artifactId);
    }
    if (d.job) downloadsHost()?.remove(d.job.id, files);
    for (const id of d.failover?.retired ?? [])
      downloadsHost()?.remove(id, true);
  }
  void updateDownloads(
    promoteDownloadBatches(allDownloads(), new Set(downloads.map((d) => d.id)))
  );
  deleteDownloads(downloads.map((d) => d.id));
}

/** Uses another version for a download that has not finished. */
export function useReplaceVersion() {
  const { client, user } = useSession();
  return React.useCallback(
    (download: Download, source: SourceInfo) => {
      if (
        user.Policy?.EnableContentDownloading === false ||
        !downloadable(source)
      )
        return;
      if (client.base === download.base) {
        void releaseHlsArtifact(client, download.preparation?.id);
        void releaseHlsArtifact(client, download.artifactId);
      }
      if (download.job) downloadsHost()?.remove(download.job.id, true);
      for (const id of download.failover?.retired ?? [])
        downloadsHost()?.remove(id, true);
      const fresh: Download = {
        ...download,
        id: newId(),
        leader: undefined,
        batch: undefined,
        version: versionOf(source),
        failover: {
          ...downloadAttempt(),
          requested: sourceKey(source),
          requestedAlias: sourceAlias(source),
        },
        job: undefined,
        local: undefined,
        preparation: undefined,
        artifactId: undefined,
        hlsRenewed: undefined,
        retirementError: undefined,
        source: undefined,
        bytes: 0,
        total: undefined,
        error: undefined,
        state: 'finding',
        addedAt: download.addedAt,
      };
      void updateDownloads(
        promoteDownloadBatches(allDownloads(), new Set([download.id]))
      );
      deleteDownloads([download.id]);
      addDownloads([fresh]);
    },
    [client, user.Policy?.EnableContentDownloading]
  );
}

/** The episodes of a show or season that can be downloaded now. */
export function useEpisodesToDownload() {
  const { client, user } = useSession();
  return React.useCallback(
    async (
      seriesId: string,
      opts: { seasonId?: string; unwatched?: boolean } = {}
    ): Promise<BaseItemDto[]> => {
      const { Items = [] } = await client.get<BaseItemDtoQueryResult>(
        `/Shows/${seriesId}/Episodes`,
        { userId: user.Id, SeasonId: opts.seasonId }
      );
      return Items.filter(
        (e) => pickable(e) && (!opts.unwatched || !e.UserData?.Played)
      );
    },
    [client, user.Id]
  );
}

/** Finds an item's finished download on this device, for this server and user. */
export function useFindDownloaded() {
  const { client, user } = useSession();
  return React.useCallback(
    (item: BaseItemDto): Download | undefined =>
      downloadsHost()
        ? allDownloads().find(
            (d) =>
              d.item.Id === item.Id &&
              d.state === 'done' &&
              d.local &&
              d.source &&
              d.base === client.base &&
              d.userId === user.Id
          )
        : undefined,
    [client.base, user.Id]
  );
}

/** The download of an item, if there is one for this server and user. */
export function useDownloadOf(
  itemId: string | undefined
): Download | undefined {
  const { client, user } = useSession();
  const list = useDownloadList();
  return React.useMemo(
    () =>
      itemId
        ? list.find(
            (d) =>
              d.item.Id === itemId &&
              d.base === client.base &&
              d.userId === user.Id
          )
        : undefined,
    [list, itemId, client.base, user.Id]
  );
}

function onHostEvent(
  event: HostEvent,
  readded: Set<string>,
  retired: Set<string>,
  paused: boolean,
  viewer: {
    base: string;
    userId?: string;
    canDownload: boolean;
    client: JellyfinClient;
  }
) {
  if (event.type === 'progress') {
    const owner = allDownloads().find(
      (d) => d.job?.id === event.id && d.state !== 'paused'
    );
    if (owner)
      setProgress(owner.id, event.bytes, event.total ?? undefined, event.speed);
    return;
  }
  setFolder(event.folder);
  const reported = new Map(event.jobs.map((j) => [j.id, j]));
  const changes: { id: string; patch: Partial<Download> }[] = [];
  const missing: Download[] = [];
  const clean: string[] = [];
  const releaseArtifacts: string[] = [];
  for (const d of allDownloads()) {
    const mine =
      viewer.canDownload &&
      d.base === viewer.base &&
      d.userId === viewer.userId;
    const failover = d.failover;
    clean.push(
      ...retiredDownloadJobs(d, reported, retired, retiring.has(d.id))
    );
    // Never map a retired worker's update onto its replacement.
    const job = d.job && reported.get(d.job.id);
    if (job) {
      if (d.retirementError && job.state === 'failed') continue;
      if (
        d.state === 'paused' &&
        job.state !== 'paused' &&
        job.state !== 'done'
      )
        continue;
      const renew = nativeHlsExpiry(
        d,
        job,
        mine && !paused && !downloadsHost()?.handsOff
      );
      const patchNext =
        renew ??
        retireFailedAttempt(
          d,
          job,
          mine && !paused && !downloadsHost()?.handsOff
        );
      if (patchNext) {
        const id = job.id;
        retired.add(id);
        retiring.add(d.id);
        // The old worker is terminal; persist its retirement before deleting
        // the old partial files. Each replacement has a fresh path and ID.
        void updateDownloads([{ id: d.id, patch: patchNext }])
          .then((saved) => {
            if (saved) {
              downloadsHost()?.remove(id, true);
              void releaseHlsArtifact(viewer.client, d.artifactId);
            } else {
              retired.delete(id);
              const rollback = failedRetirementPatch(
                d,
                patchNext,
                allDownloads().find((entry) => entry.id === d.id),
                t`Could not save the download queue`,
                job.error
              );
              if (rollback)
                return updateDownloads([{ id: d.id, patch: rollback }]);
            }
          })
          .finally(() => {
            finishRetirement(d.id);
          });
        continue;
      }
      const local = job.video
        ? { video: job.video, subtitles: job.subtitles ?? [] }
        : undefined;
      const terminalSourceError =
        job.state === 'failed' && sourceDownloadFailed(job.error)
          ? (job.error ?? undefined)
          : undefined;
      const terminalAdmissionRejected =
        job.state === 'failed' &&
        localDownloadFailure(job.error)?.kind === 'admission';
      const observed =
        failover ??
        (terminalSourceError || terminalAdmissionRejected
          ? (legacyDownloadAttempt(d) ?? downloadAttempt())
          : undefined);
      const canRenewArtifact = !!nativeHlsExpiry(d, job, true);
      const exhausted =
        observed &&
        terminalSourceError &&
        !canRenewArtifact &&
        observed.tried.length >= DOWNLOAD_ATTEMPT_LIMIT;
      const removeArtifact =
        mine &&
        !!d.artifactId &&
        (job.state === 'done' ||
          (!!terminalSourceError && !canRenewArtifact) ||
          terminalAdmissionRejected);
      const patch: Partial<Download> = {
        state: job.state,
        retirementError: undefined,
        ...(removeArtifact && { artifactId: undefined }),
        bytes: job.bytes,
        total: job.total ?? undefined,
        error: exhausted
          ? downloadFailureDetail(
              t`No download source succeeded after 12 attempts`,
              job.error,
              observed.firstSourceError ?? observed.lastSourceError,
              localizedSourceFailure
            )
          : nativeFailureText(job.error),
        local,
        ...(observed
          ? {
              failover: {
                ...observed,
                terminalSourceError,
                terminalAdmissionRejected: terminalAdmissionRejected
                  ? true
                  : undefined,
                ...(exhausted
                  ? { exhausted: true }
                  : job.state === 'failed' && !terminalSourceError
                    ? { exhausted: undefined }
                    : {}),
                ...(terminalSourceError &&
                  !canRenewArtifact && {
                    firstSourceError:
                      observed.firstSourceError ??
                      observed.lastSourceError ??
                      terminalSourceError,
                    lastSourceError: terminalSourceError,
                  }),
              },
            }
          : {}),
      };
      if (
        patch.state !== d.state ||
        patch.error !== d.error ||
        d.retirementError !== undefined ||
        patch.failover?.terminalSourceError !==
          d.failover?.terminalSourceError ||
        patch.failover?.terminalAdmissionRejected !==
          d.failover?.terminalAdmissionRejected ||
        (removeArtifact && d.artifactId !== undefined) ||
        local?.video !== d.local?.video ||
        (patch.state !== 'downloading' && patch.bytes !== d.bytes)
      ) {
        changes.push({ id: d.id, patch });
        if (removeArtifact && d.artifactId) releaseArtifacts.push(d.artifactId);
      }
    } else if (
      mine &&
      d.state !== 'paused' &&
      d.state !== 'failed' &&
      HOSTED.has(d.state) &&
      d.job &&
      !staging.has(d.job.id) &&
      !readded.has(d.job.id)
    ) {
      missing.push(d);
    }
  }
  void updateDownloads(changes).then((saved) => {
    if (saved)
      for (const artifact of releaseArtifacts)
        void releaseHlsArtifact(viewer.client, artifact);
  });
  for (const id of clean) {
    retired.add(id);
    downloadsHost()?.remove(id, true);
  }
  if (missing.length && !paused) {
    missing.forEach((d) => readded.add(d.job!.id));
    downloadsHost()?.add(missing.map((d) => d.job!));
  }
}

/** The server's default window for version searches, where it doesn't say how long to wait. */
const RATE_LIMITED_MS = 15_000;

/**
 * Keeps the page's downloads and the app's in step, and finds versions for
 * this server's downloads, a few at a time; `paused`, it starts none.
 */
export function useDownloadRunner(paused: boolean): void {
  const { client, user } = useSession();
  const refreshVersions = useFeature('refreshVersions');
  const list = useDownloadList();
  const host = downloadsHost();
  const blocked = paused || user.Policy?.EnableContentDownloading === false;
  const viewer = React.useRef({
    base: client.base,
    userId: user.Id,
    token: client.token,
    client,
    canDownload: !blocked,
  });
  viewer.current = {
    base: client.base,
    userId: user.Id,
    token: client.token,
    client,
    canDownload: !blocked,
  };
  const active = React.useRef(new Map<string, AbortController>());
  const latestPaused = React.useRef(blocked);
  latestPaused.current = blocked;
  const [ready, setReady] = React.useState(false);
  // Searches the server turned away wait until it takes them again.
  const limitedUntil = React.useRef(0);
  const [retry, setRetry] = React.useState(0);

  React.useEffect(() => {
    if (!host) return;
    const readded = new Set<string>();
    const retired = new Set<string>();
    let unsubscribe = () => {};
    let live = true;
    void loaded.then(() => {
      if (!live) return;
      unsubscribe = host.subscribe((e) =>
        onHostEvent(e, readded, retired, latestPaused.current, viewer.current)
      );
      host.list();
      setReady(true);
    });
    const configure = () =>
      host.configure({
        concurrent: settings.downloads.concurrent.read(),
        wifiOnly: settings.downloads.wifiOnly.read(),
      });
    configure();
    const unsubscribeSettings = onSettingsChange(configure);
    return () => {
      live = false;
      unsubscribe();
      unsubscribeSettings();
    };
  }, [host]);

  // Jobs the app lost meanwhile are added back.
  const wasPaused = React.useRef(blocked);
  React.useEffect(() => {
    if (wasPaused.current && !blocked && ready) host?.list();
    wasPaused.current = blocked;
  }, [blocked, ready, host]);
  React.useEffect(() => {
    if (ready && !blocked) host?.list();
  }, [client.base, user.Id, ready, blocked, host]);

  const resolve = useLatest(
    async (download: Download, controller: AbortController) => {
      const current = () =>
        !controller.signal.aborted &&
        viewer.current.canDownload &&
        viewer.current.base === download.base &&
        viewer.current.userId === download.userId &&
        viewer.current.token === client.token &&
        allDownloads().some(
          (d) =>
            d.id === download.id &&
            (d.state === 'finding' ||
              d.state === 'preparing' ||
              (d.job && (d.state === 'queued' || d.state === 'sent')))
        );
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, DOWNLOAD_LOOKUP_MS);
      try {
        if (
          download.preparation &&
          download.source &&
          hlsDownload(download.source)
        ) {
          clearTimeout(timer);
          await prepareAndPlace(
            client,
            download,
            download.source,
            current,
            controller.signal,
            refreshVersions
          );
          return;
        }
        const state = download.failover ?? downloadAttempt();
        const info = await requestPlaybackInfo(
          client,
          download.userId,
          download.item.Id!,
          {
            profile: DOWNLOAD_PROFILE,
            support: downloadSupport(),
            purpose: 'download',
            distinctHttpVersions: true,
            ...(state.refreshOnRetry && refreshVersions && { refresh: true }),
            signal: controller.signal,
          }
        );
        if (!current()) return;
        const sources = playableSources(info);
        const pick = nextDownloadSource(
          sources,
          state,
          download.group,
          downloadable
        );
        if (!pick) {
          await updateDownloads([
            {
              id: download.id,
              patch: {
                state: state.tried.length ? 'failed' : 'needs-version',
                error: state.tried.length
                  ? downloadFailureDetail(
                      t`No more download sources`,
                      state.lastSourceError,
                      state.firstSourceError,
                      localizedSourceFailure
                    )
                  : undefined,
                ...(state.tried.length
                  ? { failover: { ...state, exhausted: true } }
                  : {}),
              },
            },
          ]);
          if (!state.tried.length) release(download, null);
          return;
        }
        if (!state.tried.length)
          release(download, pick.aiostreams?.bingeGroup ?? null);
        if (hlsDownload(pick)) {
          clearTimeout(timer);
          await prepareAndPlace(
            client,
            download,
            pick,
            current,
            controller.signal,
            refreshVersions
          );
        } else await place(client, download, pick, current, controller.signal);
      } catch (e) {
        if (!current()) {
          if (
            !timedOut ||
            !viewer.current.canDownload ||
            viewer.current.base !== download.base ||
            viewer.current.userId !== download.userId ||
            !allDownloads().some(
              (d) => d.id === download.id && d.state === 'finding'
            )
          )
            return;
        }
        if (e instanceof JellyfinError && e.status === 429) {
          const f = download.failover ?? downloadAttempt();
          const count = (f.lookupErrors ?? 0) + 1;
          limitedUntil.current = Math.max(
            limitedUntil.current,
            Date.now() + (e.retryAfterMs ?? RATE_LIMITED_MS)
          );
          if (count < 3) {
            await updateDownloads([
              {
                id: download.id,
                patch: { failover: { ...f, lookupErrors: count } },
              },
            ]);
            return;
          }
        }
        await updateDownloads([
          {
            id: download.id,
            patch: {
              state: 'failed',
              error: downloadFailureDetail(
                timedOut
                  ? t`Finding download sources timed out`
                  : t`Could not find download sources`,
                download.failover?.lastSourceError,
                download.failover?.firstSourceError,
                localizedSourceFailure
              ),
            },
          },
        ]);
        if (!download.failover?.tried.length) release(download, null);
      } finally {
        clearTimeout(timer);
      }
    }
  );

  React.useEffect(() => {
    if (!host || !ready || blocked) return;
    const wait = limitedUntil.current - Date.now();
    if (wait > 0) {
      const timer = setTimeout(() => setRetry((n) => n + 1), wait);
      return () => clearTimeout(timer);
    }
    const cap = settings.downloads.searches.read();
    const waiting = list.filter(
      (d) =>
        (d.state === 'finding' || d.state === 'preparing') &&
        d.base === client.base &&
        d.userId === user.Id &&
        !active.current.has(d.id) &&
        !retiring.has(d.id) &&
        (d.leader || !d.batch || d.group !== undefined)
    );
    for (const d of waiting.slice(0, Math.max(0, cap - active.current.size))) {
      const controller = new AbortController();
      active.current.set(d.id, controller);
      void resolve.current(d, controller).finally(() => {
        active.current.delete(d.id);
        // Wakes this effect for the next one.
        updateDownloads([{ id: d.id, patch: {} }], false);
      });
    }
  }, [
    host,
    ready,
    blocked,
    list,
    client.base,
    client.token,
    user.Id,
    resolve,
    retry,
  ]);
  React.useEffect(
    () => () => {
      const attempts = active.current;
      for (const control of attempts.values()) control.abort();
    },
    [client.base, client.token, user.Id]
  );
  React.useEffect(() => {
    for (const [id, control] of active.current) {
      if (
        blocked ||
        !list.some(
          (d) =>
            d.id === id &&
            d.state !== 'paused' &&
            d.base === client.base &&
            d.userId === user.Id
        )
      )
        control.abort();
    }
  }, [blocked, list, client.base, user.Id]);
}
