import type { SourceInfo } from '@/lib/jellyfin/types';
import type { Download } from './types';

export const DOWNLOAD_ATTEMPT_LIMIT = 12;
export const DOWNLOAD_LOOKUP_MS = 35_000;

export type DownloadAttempt = {
  tried: string[];
  triedAliases?: string[];
  /** Recognized, provider-specific failures (no locators or credentials). */
  firstSourceError?: string;
  lastSourceError?: string;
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
  const tried = new Set(attempt.tried);
  const aliases = new Set(attempt.triedAliases ?? []);
  const eligible = sources.filter(
    (s) =>
      !!s.Id &&
      !!sourceKey(s) &&
      !tried.has(sourceKey(s)) &&
      (s.VenaryoDownloadKey || !aliases.has(sourceAlias(s))) &&
      allowed(s)
  );
  if (!attempt.tried.length && attempt.requested) {
    const requested = eligible.find(
      (s) =>
        sourceKey(s) === attempt.requested ||
        (attempt.requestedAlias && sourceAlias(s) === attempt.requestedAlias)
    );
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

/** Only failures of the selected source justify another source. Auth, rate limit,
 * storage, app/bridge rejection and deliberate pauses need their own remedy. */
export function sourceDownloadFailed(
  error: string | null | undefined
): boolean {
  return (
    !!error &&
    (/^The server answered (404|408|410|416|5[0-9]{2})$/.test(error) ||
      error === 'Source denied access (HTTP 403)' ||
      /^(?:Source returned no downloadable media|Source response was incomplete|Source range was invalid|Source timed out|Source disconnected|Source returned an invalid media body|Invalid download redirect|Too many download redirects)$/.test(
        error
      ) ||
      /^(?:the answer ended early|timed out|timeout|unexpected EOF)$/i.test(
        error
      ))
  );
}

/** Retire only a terminal failed native attempt of the authenticated viewer.
 * The next worker starts with its own ID and no partial path or source details.
 */
export function retireFailedAttempt(
  download: Download,
  job: { id: string; state: string; error?: string | null },
  enabled: boolean
): Partial<Download> | undefined {
  const attempt = download.failover;
  if (
    !enabled ||
    download.state === 'paused' ||
    download.job?.id !== job.id ||
    job.state !== 'failed' ||
    !attempt ||
    attempt.exhausted ||
    attempt.tried.length >= DOWNLOAD_ATTEMPT_LIMIT ||
    !sourceDownloadFailed(job.error)
  )
    return;
  return {
    state: 'finding',
    job: undefined,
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
      retired: [...attempt.retired, job.id],
    },
  };
}

/** Keep the actual, recognized source failure when showing a terminal summary. */
export function downloadFailureDetail(
  summary: string,
  error: string | null | undefined,
  firstError?: string | null
): string {
  const reasons = [
    ...new Set([firstError, error].filter(sourceDownloadFailed)),
  ];
  return [summary, ...reasons].join(' · ');
}

/** A deliberate retry starts a new bounded search after exhaustion (or an
 * unsuccessful lookup), keeping retired IDs for cleanup, not the old budget.
 * An ordinary native error such as lack of disk space retries its existing job. */
export function restartDownloadAttempt(
  download: Download
): Partial<Download> | undefined {
  const attempt = download.failover;
  if (download.state !== 'failed') return;
  if (
    download.job &&
    !(attempt?.exhausted && attempt.tried.length >= DOWNLOAD_ATTEMPT_LIMIT)
  )
    return;
  return {
    state: 'finding',
    error: undefined,
    version: undefined,
    job: undefined,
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
