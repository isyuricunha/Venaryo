import type { SourceInfo } from '@/lib/jellyfin/types';
import type { Download } from './types';

export const DOWNLOAD_ATTEMPT_LIMIT = 12;
export const DOWNLOAD_LOOKUP_MS = 35_000;

export type DownloadAttempt = {
  tried: string[];
  triedAliases?: string[];
  /** Renewed descriptors belong to an already counted logical attempt. */
  renewedKeys?: string[];
  /** A legacy job may identify only an old slot, not a delivery digest. */
  legacyTriedAliases?: string[];
  /** Recognized, provider-specific failures (no locators or credentials). */
  firstSourceError?: string;
  lastSourceError?: string;
  /** Source failure of the terminal job still attached to the download. */
  terminalSourceError?: string;
  terminalAdmissionRejected?: true;
  requested?: string;
  requestedAlias?: string;
  retired: string[];
  exhausted?: boolean;
  lookupErrors?: number;
  /** A deliberate new cycle requests fresh discovery when supported. */
  refreshOnRetry?: true;
};

export const downloadAttempt = (): DownloadAttempt => ({
  tried: [],
  retired: [],
});

/** Offer identity survives renewal. ID fallback covers ordinary Jellyfin servers. */
export const sourceKey = (source: SourceInfo): string =>
  source.VenaryoDownloadKey ||
  source.aiostreams?.id ||
  source.VenaryoOfferId ||
  source.Id ||
  '';

export const sourceAlias = (source: SourceInfo): string =>
  source.aiostreams?.id || source.Id || '';

/** The source order is the server's; a manually requested source or initial batch preference wins. */
export function nextDownloadSource(
  sources: SourceInfo[],
  attempt: DownloadAttempt,
  group: string | null | undefined,
  allowed: (source: SourceInfo) => boolean
): SourceInfo | undefined {
  if (attempt.exhausted || attempt.tried.length >= DOWNLOAD_ATTEMPT_LIMIT)
    return;
  const tried = new Set([...attempt.tried, ...(attempt.renewedKeys ?? [])]);
  const aliases = new Set(attempt.triedAliases ?? []);
  const legacyAliases = new Set(attempt.legacyTriedAliases ?? []);
  const eligible = sources.filter(
    (s) =>
      !!s.Id &&
      !!sourceKey(s) &&
      !tried.has(sourceKey(s)) &&
      !legacyAliases.has(sourceAlias(s)) &&
      (s.VenaryoDownloadKey || !aliases.has(sourceAlias(s))) &&
      allowed(s)
  );
  if (!attempt.tried.length && attempt.requested) {
    const requested =
      eligible.find((s) => sourceKey(s) === attempt.requested) ??
      (attempt.requestedAlias
        ? eligible.find((s) => sourceAlias(s) === attempt.requestedAlias)
        : undefined);
    if (requested) return requested;
  }
  // A fresh offline file starts from byte zero. Metadata about audio,
  // subtitles, runtime or cut must not disqualify a downloadable version
  // of this exact item, including entries from older persisted queues.
  if (!attempt.tried.length && group) {
    const matching = eligible.find((s) => s.aiostreams?.bingeGroup === group);
    if (matching) return matching;
  }
  return eligible[0];
}

export type SourceDownloadFailure =
  | { kind: 'http'; status: number }
  | {
      kind:
        | 'denied'
        | 'non-media'
        | 'incomplete'
        | 'range'
        | 'timeout'
        | 'disconnect'
        | 'invalid-media'
        | 'redirect'
        | 'redirect-limit'
        | 'header-scope'
        | 'hls-unsupported'
        | 'hls-unavailable'
        | 'hls-timeout';
    };

/** Fixed native failures only. Rejected redirects and unverified provider
 * header scopes make a candidate unusable; never relax the guards. */
export function sourceDownloadFailure(
  error: string | null | undefined
): SourceDownloadFailure | undefined {
  if (!error) return;
  const http = /^The server answered (404|408|410|416|5[0-9]{2})$/.exec(error);
  if (http) return { kind: 'http', status: Number(http[1]) };
  switch (error) {
    case 'Source denied access (HTTP 403)':
      return { kind: 'denied' };
    case 'Source returned no downloadable media':
      return { kind: 'non-media' };
    case 'Source response was incomplete':
      return { kind: 'incomplete' };
    case 'Source range was invalid':
      return { kind: 'range' };
    case 'Source timed out':
      return { kind: 'timeout' };
    case 'Source disconnected':
      return { kind: 'disconnect' };
    case 'Source returned an invalid media body':
      return { kind: 'invalid-media' };
    case 'Invalid download redirect':
      return { kind: 'redirect' };
    case 'Too many download redirects':
      return { kind: 'redirect-limit' };
    case 'hls-unsupported':
      return { kind: 'hls-unsupported' };
    case 'hls-unavailable':
      return { kind: 'hls-unavailable' };
    case 'hls-timeout':
      return { kind: 'hls-timeout' };
    case 'Download provider headers could not be scoped':
      return { kind: 'header-scope' };
  }
  if (/^(?:timed out|timeout)$/i.test(error)) return { kind: 'timeout' };
  if (/^(?:the answer ended early|unexpected EOF)$/i.test(error))
    return { kind: 'incomplete' };
}

export function sourceDownloadFailed(
  error: string | null | undefined
): boolean {
  return sourceDownloadFailure(error) !== undefined;
}

/** Native failures outside the source policy have a separate sanitized
 * classification. Unknown text, paths, and URLs are never shown verbatim. */
export function localDownloadFailure(
  error: string | null | undefined
):
  | { kind: 'http'; status: number }
  | { kind: 'storage' | 'admission' | 'unsupported' | 'busy' | 'unknown' }
  | undefined {
  if (!error) return;
  const http = /^The server answered ([1-5][0-9]{2})$/.exec(error);
  if (http) return { kind: 'http', status: Number(http[1]) };
  if (error === 'Download request rejected') return { kind: 'admission' };
  if (error === 'Download service temporarily busy') return { kind: 'busy' };
  if (error === "this app can't download torrents or usenet releases")
    return { kind: 'unsupported' };
  if (
    /^(?:Could not (?:create download folder|read download file|open download file|save download identity|write download file|remove download identity)|No space left on device|permission denied)$/i.test(
      error
    )
  )
    return { kind: 'storage' };
  // Native legacy I/O errors may append a local name or path; do not return it.
  if (/^Could not save .+$/i.test(error)) return { kind: 'storage' };
  return { kind: 'unknown' };
}

/** Existing queues predate delivery fingerprints. Only a recorded exact
 * source key or non-item slot can establish an initial automatic attempt. */
export function legacyDownloadAttempt(
  download: Download
): DownloadAttempt | undefined {
  if (!download.job || !download.source) return;
  const source = download.source;
  const alias =
    source.aiostreams?.id ||
    (source.Id !== download.item.Id ? source.Id : undefined);
  const key = source.VenaryoDownloadKey || alias;
  if (!key) return;
  return {
    ...downloadAttempt(),
    tried: [key],
    ...(alias && { triedAliases: [alias] }),
    ...(!source.VenaryoDownloadKey && alias && { legacyTriedAliases: [alias] }),
  };
}

/** Retire only a terminal failed native attempt of the authenticated viewer.
 * The next worker starts with its own ID and no partial path or source details.
 */
export function retireFailedAttempt(
  download: Download,
  job: { id: string; state: string; error?: string | null },
  enabled: boolean
): Partial<Download> | undefined {
  const attempt = download.failover ?? legacyDownloadAttempt(download);
  if (
    !enabled ||
    download.state === 'paused' ||
    download.job?.id !== job.id ||
    job.state !== 'failed' ||
    !attempt ||
    !attempt.tried.length ||
    attempt.exhausted ||
    attempt.tried.length >= DOWNLOAD_ATTEMPT_LIMIT ||
    !sourceDownloadFailed(job.error)
  )
    return;
  return {
    state: 'finding',
    job: undefined,
    preparation: undefined,
    artifactId: undefined,
    hlsRenewed: undefined,
    retirementError: undefined,
    local: undefined,
    version: undefined,
    source: undefined,
    subtitleStreams: undefined,
    bytes: 0,
    total: undefined,
    error: undefined,
    failover: {
      ...attempt,
      firstSourceError:
        attempt.firstSourceError ??
        attempt.lastSourceError ??
        job.error ??
        undefined,
      lastSourceError: job.error ?? undefined,
      terminalSourceError: undefined,
      terminalAdmissionRejected: undefined,
      retired: [...attempt.retired, job.id],
    },
  };
}

/** Restore every field changed by an undurable retirement, including fields
 * that were absent before. A removed/replaced or independently advanced job
 * must never be resurrected; preserve an explicit pause made meanwhile. */
export function failedRetirementPatch(
  previous: Download,
  transition: Partial<Download>,
  current: Download | undefined,
  message: string,
  sourceError: string | null | undefined
): Partial<Download> | undefined {
  if (
    !current ||
    current.id !== previous.id ||
    current.job ||
    current.failover !== transition.failover ||
    ![transition.state, 'paused'].includes(current.state)
  )
    return;
  const restored = Object.fromEntries(
    (Object.keys(transition) as (keyof Download)[]).map((key) => [
      key,
      previous[key],
    ])
  ) as Partial<Download>;
  return {
    ...restored,
    state: current.state === 'paused' ? 'paused' : 'failed',
    error: message,
    retirementError: sourceDownloadFailed(sourceError)
      ? (sourceError ?? undefined)
      : undefined,
  };
}

/** Keep the actual, recognized source failure when showing a terminal summary. */
export function downloadFailureDetail(
  summary: string,
  error: string | null | undefined,
  firstError?: string | null,
  format: (reason: SourceDownloadFailure, error: string) => string = (_, raw) =>
    raw
): string {
  const details = [firstError, error].flatMap((value) => {
    if (!value) return [];
    const reason = sourceDownloadFailure(value);
    return reason ? [format(reason, value)] : [];
  });
  return [summary, ...new Set(details)].join(' · ');
}

/** A deliberate retry starts a new bounded search after exhaustion (or an
 * unsuccessful lookup), keeping retired IDs for cleanup, not the old budget.
 * An ordinary native error such as lack of disk space retries its existing job. */
export function restartDownloadAttempt(
  download: Download
): Partial<Download> | undefined {
  const attempt = download.failover;
  if (download.state !== 'failed' && download.state !== 'needs-version') return;
  if (
    download.job &&
    !sourceDownloadFailed(attempt?.terminalSourceError) &&
    !sourceDownloadFailed(download.error) &&
    !sourceDownloadFailed(download.retirementError) &&
    !attempt?.terminalAdmissionRejected &&
    download.error !== 'Download request rejected' &&
    !(attempt?.exhausted && attempt.tried.length >= DOWNLOAD_ATTEMPT_LIMIT)
  )
    return;
  return {
    state: 'finding',
    error: undefined,
    version: undefined,
    job: undefined,
    preparation: undefined,
    artifactId: undefined,
    hlsRenewed: undefined,
    retirementError: undefined,
    source: undefined,
    local: undefined,
    subtitleStreams: undefined,
    bytes: 0,
    total: undefined,
    failover: {
      ...downloadAttempt(),
      refreshOnRetry: true,
      ...(attempt?.requested && { requested: attempt.requested }),
      ...(attempt?.requestedAlias && {
        requestedAlias: attempt.requestedAlias,
      }),
      retired: [
        ...new Set([
          ...(attempt?.retired ?? []),
          ...(download.job ? [download.job.id] : []),
        ]),
      ],
    },
  };
}

/** A native snapshot may arrive while IndexedDB still contains the previous
 * attempt. Only collect retired IDs after the retirement was persisted. */
export function retiredDownloadJobs(
  download: Download,
  reported: { has(id: string): boolean },
  removed: ReadonlySet<string>,
  persisting: boolean
): string[] {
  if (persisting) return [];
  return (download.failover?.retired ?? []).filter(
    (id) => reported.has(id) && !removed.has(id)
  );
}

/** A removed or manually replaced unresolved leader must release its batch.
 * Never promote a cancelled sibling or change a batch already assigned a group.
 */
export function promoteDownloadBatches(
  downloads: Download[],
  removed: Set<string>
) {
  const changes: { id: string; patch: Partial<Download> }[] = [];
  for (const old of downloads.filter(
    (d) => removed.has(d.id) && d.leader && d.batch
  )) {
    const siblings = downloads.filter(
      (d) =>
        d.batch === old.batch &&
        !removed.has(d.id) &&
        d.group === undefined &&
        !d.job &&
        (d.state === 'finding' || d.state === 'paused')
    );
    const next = siblings.find((d) => d.state === 'finding') ?? siblings[0];
    if (next)
      changes.push({ id: next.id, patch: { leader: true, group: null } });
  }
  return changes;
}
