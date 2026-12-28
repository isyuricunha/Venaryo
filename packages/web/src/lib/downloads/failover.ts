import type { SourceInfo } from '@/lib/jellyfin/types';
import type { Download } from './types';

export const DOWNLOAD_ATTEMPT_LIMIT = 12;
export const DOWNLOAD_LOOKUP_MS = 35_000;

/** Only non-secret metadata is retained across app restarts. */
export type DownloadPreference = {
  languages: string[];
  subtitles: string[];
  editions: string[];
  runtime?: number;
  release?: string;
};

export type DownloadAttempt = {
  tried: string[];
  preference?: DownloadPreference;
  requested?: string;
  retired: string[];
  exhausted?: boolean;
  lookupErrors?: number;
};

export const downloadAttempt = (): DownloadAttempt => ({
  tried: [],
  retired: [],
});

/** Offer identity survives renewal. ID fallback covers ordinary Jellyfin servers. */
export const sourceKey = (source: SourceInfo): string =>
  source.VenaryoOfferId || source.aiostreams?.id || source.Id || '';

const values = (xs: (string | null | undefined)[]) =>
  [
    ...new Set(
      xs.flatMap((x) =>
        x?.trim() && !/^(und|unknown|undefined)$/i.test(x.trim())
          ? [x.trim().toLowerCase().replaceAll('_', '-')]
          : []
      )
    ),
  ].sort();

export function downloadPreference(source: SourceInfo): DownloadPreference {
  const audio = (source.MediaStreams ?? []).filter((s) => s.Type === 'Audio');
  const subtitles = (source.MediaStreams ?? []).filter(
    (s) => s.Type === 'Subtitle'
  );
  return {
    // Preserve actual and declared region/cut labels, not just the primary locale.
    languages: values([
      ...(source.aiostreams?.languages ?? []),
      ...audio.map((s) => s.Language),
    ]),
    subtitles: values(
      subtitles.map((s) =>
        s.Language ? s.Language + (s.IsForced ? ':forced' : '') : undefined
      )
    ),
    editions: values(source.aiostreams?.editions ?? []),
    runtime:
      source.RunTimeTicks && source.RunTimeTicks > 0
        ? source.RunTimeTicks
        : undefined,
    release: source.aiostreams?.release,
  };
}

const equal = (a: string[], b: string[]) =>
  a.length === b.length && a.every((s, i) => s === b[i]);

export function compatibleDownload(
  preference: DownloadPreference,
  source: SourceInfo
): boolean {
  const candidate = downloadPreference(source);
  const sameRelease =
    !!preference.release && preference.release === candidate.release;
  if (!equal(preference.editions, candidate.editions)) return false;
  if (!equal(preference.languages, candidate.languages)) return false;
  if (!preference.languages.length && !sameRelease) return false;
  if (!preference.subtitles.every((s) => candidate.subtitles.includes(s)))
    return false;
  // PlaybackInfo is scoped to this item. Conflicting runtime or edition data excludes a cut.
  if (
    preference.runtime &&
    candidate.runtime &&
    Math.abs(preference.runtime - candidate.runtime) >
      Math.min(600_000_000, preference.runtime * 0.01)
  )
    return false;
  return true;
}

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
  const eligible = sources.filter(
    (s) => !!s.Id && !!sourceKey(s) && !tried.has(sourceKey(s)) && allowed(s)
  );
  if (!attempt.tried.length && attempt.requested) {
    const requested = eligible.find((s) => sourceKey(s) === attempt.requested);
    if (requested) return requested;
  }
  const choices = eligible.filter(
    (s) => !attempt.preference || compatibleDownload(attempt.preference, s)
  );
  if (!attempt.tried.length && group) {
    const matching = choices.find((s) => s.aiostreams?.bingeGroup === group);
    if (matching) return matching;
  }
  return choices[0];
}

/** Only failures of the selected source justify another source. Auth, rate limit,
 * storage, app/bridge rejection and deliberate pauses need their own remedy. */
export function sourceDownloadFailed(
  error: string | null | undefined
): boolean {
  return (
    !!error &&
    (/^The server answered (403|404|408|410|416|5[0-9]{2})$/.test(error) ||
      /^(?:Source returned no downloadable media|Source response was incomplete|Source range was invalid|Source timed out|Source disconnected|Source returned an invalid media body)$/.test(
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
    failover: { ...attempt, retired: [...attempt.retired, job.id] },
  };
}
