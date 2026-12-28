/* eslint-disable lingui/no-unlocalized-strings -- folder names media players read */
import type { JellyfinClient } from '@/lib/jellyfin/client';
import { backdropUrl, logoUrl, posterUrl } from '@/lib/artwork/urls';
import { requiredHeaders } from '@/lib/playback/stream';
import { textSubtitles, subtitleUrl } from '@/lib/subtitles/tracks';
import { torrentRef, usenetRef } from '@/lib/streams';
import type { BaseItemDto, SourceInfo } from '@/lib/jellyfin/types';
import type { HostFile, HostJob } from './types';
import { downloadSelection } from './selection';
import { hlsArtifactFilePath, hlsDownload } from './hls-prepare';

/** What the desktop app accepts; anything else is saved as Matroska, which players sniff anyway. */
const VIDEO_TYPES = new Set([
  'mkv',
  'mp4',
  'm4v',
  'avi',
  'mov',
  'webm',
  'ts',
  'm2ts',
  'wmv',
  'flv',
  'mpg',
  'mpeg',
  'ogv',
  '3gp',
]);

const SUBTITLE_TYPES = new Set(['srt', 'vtt', 'ass', 'ssa', 'sub', 'sup']);

/** A file or folder name every system takes. */
export function cleanName(name: string): string {
  const cleaned = name
    // eslint-disable-next-line no-control-regex
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/, '')
    .slice(0, 120);
  if (!cleaned) return 'Untitled';
  return /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(cleaned)
    ? `_${cleaned}`
    : cleaned;
}

const pad = (n: number) => String(n).padStart(2, '0');

function videoType(source: SourceInfo): string {
  const named = source.aiostreams?.filename?.split('.').pop()?.toLowerCase();
  if (named && VIDEO_TYPES.has(named)) return named;
  const container = source.Container?.split(',')
    .map((c) => c.trim().toLowerCase())
    .find((c) => VIDEO_TYPES.has(c));
  return container ?? 'mkv';
}

/** Where an item goes, named the way media servers expect, so the folder works in one too. */
export function placeOf(
  item: BaseItemDto,
  series: BaseItemDto | undefined
): { folder: string; base: string; showFolder?: string } {
  if (item.Type !== 'Episode') {
    const name = cleanName(
      item.ProductionYear
        ? `${item.Name} (${item.ProductionYear})`
        : `${item.Name}`
    );
    return { folder: `Movies/${name}`, base: name };
  }
  const year = series?.ProductionYear;
  const show = cleanName(
    `${item.SeriesName ?? series?.Name ?? 'Show'}${year ? ` (${year})` : ''}`
  );
  const season = item.ParentIndexNumber ?? 0;
  const numbers =
    item.IndexNumber == null
      ? ''
      : `S${pad(season)}E${pad(item.IndexNumber)}${item.IndexNumberEnd ? `-E${pad(item.IndexNumberEnd)}` : ''}`;
  const base = cleanName(
    [show, numbers, item.Name].filter(Boolean).join(' - ')
  );
  return {
    showFolder: `Shows/${show}`,
    folder: `Shows/${show}/Season ${pad(season)}`,
    base,
  };
}

function subtitleFiles(
  client: JellyfinClient,
  source: SourceInfo,
  at: string
): { files: HostFile[]; streams: number[] } {
  const used = new Set<string>();
  const files: HostFile[] = [];
  const streams: number[] = [];
  for (const stream of textSubtitles(source)) {
    const url = subtitleUrl(client, stream, { original: true });
    const type = url?.match(/Stream\.(\w+)(?=\?|$)/)?.[1]?.toLowerCase();
    if (!url || !type || !SUBTITLE_TYPES.has(type)) continue;
    const tags = [stream.Language || 'und', stream.IsForced && 'forced']
      .filter(Boolean)
      .join('.');
    // Two of one language get a number, as players read the language from the name.
    let name = `${at}.${tags}`;
    for (let n = 2; used.has(name); n++) name = `${at}.${n}.${tags}`;
    used.add(name);
    files.push({ url, path: `${name}.${type}`, kind: 'subtitle' });
    streams.push(stream.Index!);
  }
  return { files, streams };
}

function imageFiles(
  client: JellyfinClient,
  item: BaseItemDto,
  series: BaseItemDto | undefined,
  place: ReturnType<typeof placeOf>
): HostFile[] {
  const owner = series ?? item;
  const root = place.showFolder ?? place.folder;
  const files: HostFile[] = [];
  const add = (url: string | null, path: string) => {
    if (url) files.push({ url, path, kind: 'image' });
  };
  add(posterUrl(client, owner, { maxWidth: 1000 }), `${root}/poster.jpg`);
  add(backdropUrl(client, owner, { maxWidth: 1920 }), `${root}/fanart.jpg`);
  add(logoUrl(client, owner, { maxWidth: 800 }), `${root}/clearlogo.png`);
  if (item.Type === 'Episode' && item.ImageTags?.Primary)
    add(
      client.url(`/Items/${item.Id}/Images/Primary`, {
        tag: item.ImageTags.Primary,
        maxWidth: 960,
      }),
      `${place.folder}/${place.base}-thumb.jpg`
    );
  return files;
}

/** The version's details without its addresses and headers, which can carry sign-ins. */
export function versionDetails(source: SourceInfo): SourceInfo {
  const {
    Path: _path,
    TranscodingUrl: _transcode,
    RequiredHttpHeaders: _headers,
    VenaryoDownloadScope: _scope,
    ...rest
  } = source;
  return {
    ...rest,
    MediaStreams: source.MediaStreams?.map(({ DeliveryUrl: _url, ...s }) => s),
  };
}

/** Everything a download saves: the video, its subtitles, art and details. */
export function hostJob(
  client: JellyfinClient,
  id: string,
  item: BaseItemDto,
  series: BaseItemDto | undefined,
  source: SourceInfo,
  opts: { subtitles: boolean; isolated?: boolean; preparedHlsId?: string }
): { job: HostJob; subtitleStreams: number[] } {
  const normal = placeOf(item, series);
  // A new native attempt never opens a previous attempt's partial files.
  // Unit paths remain stable when the same job resumes, even across restart.
  const place = opts.isolated
    ? {
        ...normal,
        folder: `Venaryo Downloads/${id}/${normal.folder}`,
        showFolder: normal.showFolder
          ? `Venaryo Downloads/${id}/${normal.showFolder}`
          : undefined,
      }
    : normal;
  const at = `${place.folder}/${place.base}`;
  const selection = {
    ...downloadSelection(source),
    ApiKey: client.token,
  };
  const prepared = opts.preparedHlsId;
  if (
    (source.VenaryoDownloadFormat === 'hls-mkv' || prepared !== undefined) &&
    (!prepared || !hlsDownload(source))
  )
    throw Error('prepared HLS artifact required');
  const video = prepared
    ? client.url(hlsArtifactFilePath(prepared), {
        ApiKey: client.token,
      })
    : client.url(`/Items/${item.Id}/Download`, selection);
  const subtitles = opts.subtitles
    ? subtitleFiles(client, source, at)
    : { files: [], streams: [] };
  const torrent = prepared ? undefined : torrentRef(source);
  const usenet = prepared ? undefined : usenetRef(source);
  const engine = !!torrent || !!usenet;
  const job: HostJob = {
    id,
    title: place.base,
    versionId: source.Id!,
    files: [
      {
        url: engine ? '' : video,
        torrent,
        usenet,
        choose: engine
          ? client.url(`/Items/${item.Id}/ChooseFile`, selection)
          : undefined,
        path: `${at}.${prepared ? 'mkv' : videoType(source)}`,
        kind: 'video',
        // Engine/direct files keep initial-origin headers. The normal URL is
        // the authenticated server redirect; provider headers belong only to
        // its attested upstream destination, not this first-party request.
        ...(prepared
          ? {}
          : engine
            ? { headers: requiredHeaders(source) }
            : { upstreamHeaders: requiredHeaders(source) ?? {} }),
      },
      ...subtitles.files,
      ...imageFiles(client, item, series, place),
    ],
    texts: [
      {
        path: `${at}.json`,
        text: JSON.stringify(
          {
            item,
            series,
            version: versionDetails(
              prepared ? { ...source, Container: 'mkv' } : source
            ),
          },
          null,
          2
        ),
      },
    ],
  };
  return { job, subtitleStreams: subtitles.streams };
}
