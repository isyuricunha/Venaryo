import { createHash } from 'node:crypto';
import { zeusReleaseFields, type ZeusRelease } from './catalog-zeus.js';
import { nikaCatalogFields as nika } from './catalog-nika.js';
import type { AnimeRecord } from '../anime-database/types.js';
import type { MetaPreview } from '../db/schemas.js';
import { IdParser, type IdType } from '../utils/id-parser.js';
import { defaultVideoIdOf } from './dto.js';
import { providerIdClaimsFrom, providerIdsFrom } from './enrichment.js';

export type CatalogMember = {
  type: string;
  id: string;
  numbering: 'show' | 'entry';
  /** Verified alternative public parent ID returned by the metadata addon. */
  tmdbId?: string;
  season?: number;
  firstEpisode?: number;
};
export type CatalogWork = {
  key: string;
  primary: CatalogMember;
  members: CatalogMember[];
};
export type CatalogIdentity = {
  key: string;
  member: CatalogMember;
  rank: number;
  claims?: Record<string, string>;
};

const providers: Record<string, IdType> = {
  Imdb: 'imdbId',
  Tmdb: 'themoviedbId',
  Tvdb: 'thetvdbId',
  MyAnimeList: 'malId',
  Kitsu: 'kitsuId',
  AniList: 'anilistId',
  AniDB: 'anidbId',
};
const canonicalParents: IdType[] = ['imdbId', 'themoviedbId', 'thetvdbId'];
const entries: IdType[] = ['malId', 'anilistId', 'anidbId', 'kitsuId'];
const positive = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const validId = (key: IdType, value: unknown) => {
  const v =
    typeof value === 'string' ||
    (typeof value === 'number' && Number.isSafeInteger(value))
      ? String(value)
      : '';
  return (key === 'imdbId' ? /^tt\d{1,16}$/ : /^[1-9]\d{0,14}$/).test(v)
    ? v
    : undefined;
};
function strictName(v: string): string {
  return v.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim();
}
export function catalogLookupNames(item: MetaPreview): string[] {
  const labels = [item.name, item.originalTitle].flatMap((raw) => {
    if (typeof raw !== 'string' || raw.length > 256) return [];
    return [
      raw
        .trim()
        .replace(
          /\s*[\[(](?:dub(?:lado)?|dubbed|sub(?:bed)?|leg(?:endado)?|d|l)[\])]\s*$/iu,
          ''
        )
        .trim(),
    ];
  });
  if (typeof item.id === 'string' && item.id.startsWith('zeusanime2:')) {
    const release = zeusFor(item);
    // Unlike a parent-ID-backed record, the packet needs an exhaustive lookup
    // of its exact edition label. Do not fold distinct punctuation, Unicode
    // forms or whitespace into one edition, nor query an unrelated alias.
    return release && labels.includes(release.title) ? [release.title] : [];
  }
  return [
    ...new Set(
      labels.map((n) => n.normalize('NFKC')).filter((n) => n.length >= 3)
    ),
  ];
}
export function catalogYear(item: MetaPreview): number | undefined {
  const y = /^(\d{4})(?:$|[^\d])/.exec(String(item.releaseInfo ?? ''))?.[1];
  const n = Number(y);
  return n >= 1870 && n <= 2200 ? n : undefined;
}
function isTitle(item: MetaPreview): boolean {
  return (
    (item.type === 'series' ||
      item.type === 'anime' ||
      item.type === 'movie') &&
    !item.collection &&
    !defaultVideoIdOf(item) &&
    typeof item.id === 'string' &&
    item.id.length > 0 &&
    item.id.length <= 8192
  );
}
// The lookup and projection steps can share a preview. Inflate its envelope
// only once without retaining either private IDs or feed objects globally.
const zeusByPreview = new WeakMap<
  MetaPreview,
  { id: string; value?: ZeusRelease }
>();
function zeusFor(item: MetaPreview): ZeusRelease | undefined {
  if (!item.id.startsWith('zeusanime2:')) return;
  const cached = zeusByPreview.get(item);
  if (cached?.id === item.id) return cached.value;
  const value = zeusReleaseFields(item.id);
  zeusByPreview.set(item, { id: item.id, value });
  return value;
}
type Keys = {
  ids: Map<IdType, string>;
  parsed: ReturnType<typeof IdParser.parse>;
  nika?: ReturnType<typeof nika>;
  zeus?: ZeusRelease;
  bad: boolean;
};
function keysFor(item: MetaPreview): Keys {
  const parsed = IdParser.parse(item.id, item.type);
  const ids = new Map<IdType, string>();
  let bad = !!(parsed?.season || parsed?.episode);
  function add(key: IdType, v: unknown) {
    if (v == null) return;
    const id = validId(key, v);
    if (!id || (ids.has(key) && ids.get(key) !== id)) bad = true;
    else ids.set(key, id);
  }
  if (
    parsed &&
    (canonicalParents.includes(parsed.type) || entries.includes(parsed.type))
  )
    add(parsed.type, parsed.value);
  const claims = item.id.startsWith('zeusanime2:')
    ? providerIdClaimsFrom(item)
    : Object.entries(providerIdsFrom(item));
  for (const [k, v] of claims) if (providers[k]) add(providers[k], v);
  const packet = item.id.startsWith('nikaanime2:') ? nika(item.id) : undefined;
  if (item.id.startsWith('nikaanime2:') && !packet) bad = true;
  if (packet) {
    add('malId', packet.mal);
    add('anilistId', packet.anilist);
  }
  const zeus = zeusFor(item);
  if (item.id.startsWith('zeusanime2:') && !zeus) bad = true;
  return { parsed, ids, nika: packet, zeus, bad };
}
export function catalogLookupIds(
  item: MetaPreview
): { type: IdType; value: string }[] {
  if (!isTitle(item)) return [];
  const { bad, ids, zeus } = keysFor(item);
  // For single-release envelopes, provider IDs can veto but never rescue an
  // empty, unavailable or over-budget edition-name lookup.
  return bad || zeus ? [] : [...ids].map(([type, value]) => ({ type, value }));
}
export function needsCatalogNameLookup(item: MetaPreview) {
  if (!isTitle(item)) return false;
  const keys = keysFor(item);
  if (keys.zeus) {
    return (
      !keys.bad &&
      item.type !== 'movie' &&
      catalogLookupNames(item).length === 1
    );
  }
  // An opaque AFHD title has neither MAL nor an IMDb ID. Only associate its
  // exact label with a unique authoritative record (never two provider cards
  // with each other), and only in this known anime-specific namespace.
  return (
    !keys.bad &&
    !keys.ids.size &&
    (/^afhd:[1-9]\d{0,15}$/.test(item.id) ||
      (!!keys.nika && keys.nika.episode > 0))
  );
}
function matchesName(names: string[], record: AnimeRecord): boolean {
  const official = [
    record.title,
    ...(record.synonyms ?? []),
    record.imdb?.title,
    record.trakt?.title,
  ]
    .filter((v): v is string => typeof v === 'string')
    .map(strictName);
  return names.some((n) => official.includes(strictName(n)));
}
function publicBase(type: IdType, id: string) {
  const prefix: Partial<Record<IdType, string>> = {
    imdbId: '',
    themoviedbId: 'tmdb:',
    thetvdbId: 'tvdb:',
    malId: 'mal:',
    anilistId: 'anilist:',
    anidbId: 'anidb:',
    kitsuId: 'kitsu:',
  };
  return (prefix[type] ?? type + ':') + id;
}
function work(kind: 'movie' | 'series', type: IdType, id: string) {
  return kind + ':' + publicBase(type, id);
}
function placement(
  r: AnimeRecord
): { season: number; firstEpisode: number } | undefined {
  const seasons = [
    r.imdb?.fromSeason,
    r.tmdb?.seasonNumber,
    r.tvdb?.seasonNumber,
  ].filter((x) => x != null);
  const starts = [
    r.imdb?.fromEpisode,
    r.tmdb?.fromEpisode,
    r.tvdb?.fromEpisode,
  ].filter((x) => x != null);
  if (
    !seasons.length ||
    !seasons.every((x) => positive(x) && x === seasons[0]) ||
    starts.some((x) => !positive(x) || x !== starts[0]) ||
    r.imdb?.nonImdbEpisodes?.length ||
    (r.imdb?.id && r.ids.imdbId && r.imdb.id !== r.ids.imdbId) ||
    r.tvdb?.episodeMappings?.length ||
    r.trakt?.mayInvalid ||
    (r.trakt?.isSplitCour && (!starts.length || starts[0] === 1))
  )
    return;
  return { season: Number(seasons[0]), firstEpisode: Number(starts[0] ?? 1) };
}

/**
 * A Zeus release isn't a show ID. Only accept an exact edition label, not a
 * franchise's shared IMDb title. The local index must independently connect
 * that edition to a public parent and unambiguous episode numbering.
 */
function identifyZeusRelease(
  item: MetaPreview,
  release: ZeusRelease,
  records: readonly AnimeRecord[],
  claimed: ReadonlyMap<IdType, string>
): CatalogIdentity | undefined {
  if (item.type !== 'series' && item.type !== 'anime') return;
  const label = release.title;
  if (!catalogLookupNames(item).includes(label)) return;
  // Keep competing specials/remakes when checking ambiguity. Never use an
  // upload date, a poster, or the supplied year to break ties.
  const matches = new Map(
    records
      .filter((r) => [r.title, ...(r.synonyms ?? [])].some((n) => n === label))
      .map((r) => [r.rid, r])
  );
  if (matches.size !== 1) return;
  const r = [...matches.values()][0];
  const year = catalogYear(item);
  if (
    (r.type !== 'TV' && r.type !== 'ONA') ||
    r.tmdb?.type === 'movie' ||
    r.trakt?.type === 'movies' ||
    (item.releaseInfo != null &&
      String(item.releaseInfo).trim() !== '' &&
      (!year || year !== r.animeSeason?.year)) ||
    !entries.some((k) => validId(k, r.ids[k])) ||
    [...claimed].some(([k, v]) => validId(k, r.ids[k]) !== v)
  )
    return;
  const pos = placement(r);
  if (
    !pos ||
    pos.firstEpisode !== 1 ||
    !(release.season === 1 || release.season === pos.season)
  )
    return;
  // A placement not tied to any public parent doesn't prove that the
  // provider's local S01 and the public parent's numbered season correspond.
  for (const k of canonicalParents) {
    const v = validId(k, r.ids[k]);
    const proved =
      k === 'imdbId'
        ? r.imdb?.id === v && r.imdb?.fromSeason === pos.season
        : k === 'themoviedbId'
          ? r.tmdb?.seasonNumber === pos.season
          : r.tvdb?.seasonNumber === pos.season;
    if (v && proved)
      return {
        key: work('series', k, v),
        member: { type: item.type, id: item.id, numbering: 'entry', ...pos },
        // Prefer a complete entry over a single-episode announcement.
        rank: 5,
        claims: publicClaims(
          new Map(Object.entries(r.ids) as [IdType, string | number][])
        ),
      };
  }
}
/** A verified group key is derived from a public provider ID, never a name,
 * opaque addon ID, URL, bitmap/poster or the dataset's unstable row number. */
export function identifyCatalogWork(
  item: MetaPreview,
  records: readonly AnimeRecord[],
  mappedImdb?: string,
  matchedProvider = false
): CatalogIdentity | undefined {
  if (!isTitle(item)) return;
  const { ids, parsed, nika: packet, zeus, bad } = keysFor(item);
  if (!bad && zeus) return identifyZeusRelease(item, zeus, records, ids);
  if (bad || (!ids.size && !needsCatalogNameLookup(item))) return;
  const kind = item.type === 'movie' ? 'movie' : 'series';
  const names = catalogLookupNames(item);
  const year = catalogYear(item);
  if (packet?.year && year && packet.year !== year) return;
  const yearHint = packet?.year ?? year;
  const isRoot = !!parsed && canonicalParents.includes(parsed.type);
  const isEntry =
    !!packet ||
    (!!parsed && entries.includes(parsed.type)) ||
    [...ids.keys()].some((k) => entries.includes(k)) ||
    needsCatalogNameLookup(item);
  const typedRecords = records.filter((r) =>
    kind === 'movie' ? r.type === 'MOVIE' : r.type === 'TV' || r.type === 'ONA'
  );
  const distinct = Array.from(
    new Map(typedRecords.map((r) => [r.rid, r])).values()
  );
  const values = [...ids];
  const relevant = distinct.filter(
    (r) =>
      values.some(([k, v]) => String(r.ids[k]) === v) ||
      (!ids.size && matchesName(names, r))
  );
  const candidates = relevant.filter(
    (r) =>
      values.every(([k, v]) => r.ids[k] == null || String(r.ids[k]) === v) &&
      (!yearHint ||
        !r.animeSeason?.year ||
        r.animeSeason.year === yearHint ||
        (isRoot && !isEntry))
  );
  // Do not adopt a single ID from contradicted evidence. A root preview may
  // legitimately refer to multiple cours; it already addresses the entire show.
  if (relevant.length && !candidates.length) return;
  if (kind === 'series' && isEntry && (!isRoot || packet)) {
    let c = candidates;
    if (c.length > 1 || !ids.size) c = c.filter((r) => matchesName(names, r));
    if (c.length !== 1) return;
    const r = c[0];
    if (!ids.size) {
      if (!matchesName(names, r)) return;
      if (packet) {
        if (
          !positive(packet.season) ||
          !positive(packet.episode) ||
          (!matchedProvider && (!yearHint || yearHint !== r.animeSeason?.year))
        )
          return;
      } else if (!regularAfhdEvidence(item, names, r, yearHint)) return;
    }
    const claims = publicClaims(
      new Map(Object.entries(r.ids) as [IdType, string | number][])
    );
    const pos = placement(r);
    if (
      packet &&
      packet.episode > 0 &&
      pos &&
      !catalogEpisodeCoordinate(
        { id: item.id, type: item.type, numbering: 'entry', ...pos },
        packet.season,
        packet.episode
      )
    )
      return;
    if (pos)
      for (const p of canonicalParents) {
        const v = validId(p, r.ids[p]);
        if (v)
          return {
            key: work(kind, p, v),
            member: {
              id: item.id,
              type: item.type,
              numbering: 'entry',
              ...pos,
            },
            rank: 4,
            claims,
          };
      }
    for (const k of entries) {
      const v = validId(k, r.ids[k]);
      if (v)
        return {
          key: work(kind, k, v),
          member: {
            id: item.id,
            type: item.type,
            numbering: 'entry',
            season: 1,
            firstEpisode: 1,
          },
          rank: 5,
          claims,
        };
    }
    return;
  }
  // An unparsed provider with only a parent ID might in fact denote a season
  // independently. Never turn an opaque entry into a whole show without proof.
  if (kind === 'series' && !isRoot) return;
  const merged = new Map(ids);
  if (candidates.length === 1) {
    for (const k of canonicalParents) {
      const v = validId(k, candidates[0].ids[k]);
      if (v && !merged.has(k)) merged.set(k, v);
    }
  } else if (candidates.length > 1) {
    for (const k of canonicalParents) {
      const v = candidates[0].ids[k];
      if (
        v != null &&
        candidates.every((r) => String(r.ids[k]) === String(v)) &&
        !merged.has(k)
      )
        merged.set(k, String(v));
    }
  }
  const mapped = validId('imdbId', mappedImdb);
  if (mapped) {
    if (merged.has('imdbId') && merged.get('imdbId') !== mapped) return;
    merged.set('imdbId', mapped);
  }
  for (const k of canonicalParents) {
    const v = validId(k, merged.get(k));
    if (v)
      return {
        key: work(kind, k, v),
        member: { id: item.id, type: item.type, numbering: 'show' },
        rank:
          parsed?.type === 'imdbId'
            ? 0
            : parsed?.type === 'themoviedbId'
              ? 1
              : parsed?.type === 'thetvdbId'
                ? 2
                : 3,
        claims: publicClaims(merged),
      };
  }
  return;
}
function regularAfhdEvidence(
  item: MetaPreview,
  names: string[],
  r: AnimeRecord,
  year: number | undefined
) {
  // AFHD has no strong cross-provider ID; require its known namespace, exact official title and supplied premiere year.
  return (
    /^afhd:[1-9]\d{0,15}$/.test(item.id) &&
    matchesName(names, r) &&
    !!(year && r.animeSeason?.year === year)
  );
}
export function catalogEpisodeCoordinate(
  member: CatalogMember,
  s: number,
  e: number
): { season: number; episode: number } | undefined {
  if (
    !Number.isSafeInteger(s) ||
    s < 0 ||
    s > 32767 ||
    !positive(e) ||
    e > 32767
  )
    return;
  if (member.numbering === 'show') return { season: s, episode: e };
  if (!positive(member.season) || !positive(member.firstEpisode)) return;
  // Specials have their own numbering. A season-scoped source may reset to S1
  // or already use its verified season, never arbitrarily retag another season.
  if (s !== 1 && s !== member.season) return;
  const episode = member.firstEpisode + e - 1;
  if (episode > 32767) return;
  return { season: member.season, episode };
}

/** A release may supply exactly one video, not every video in the work.
 * Return its verified coordinates in the composed, public season grid. */
export function catalogMemberReleaseCoordinate(
  member: CatalogMember
): { season: number; episode: number } | undefined {
  if (
    member.numbering !== 'entry' ||
    member.firstEpisode !== 1 ||
    !member.id.startsWith('zeusanime2:')
  )
    return;
  const release = zeusReleaseFields(member.id);
  return (
    release && catalogEpisodeCoordinate(member, release.season, release.episode)
  );
}

function publicClaims(ids: ReadonlyMap<IdType, string | number>) {
  const result: Record<string, string> = {};
  for (const k of [...canonicalParents, ...entries]) {
    const v = validId(k, ids.get(k));
    if (v) result[k] = v;
  }
  return result;
}
export function catalogWorkDiscoveryEligible(item: MetaPreview): boolean {
  if (!isTitle(item)) return false;
  const k = keysFor(item);
  if (k.bad) return false;
  return !!(
    k.ids.size ||
    (k.zeus && needsCatalogNameLookup(item)) ||
    (catalogLookupNames(item).length &&
      (k.nika?.candidateKeys.length ||
        (needsCatalogNameLookup(item) && catalogYear(item))))
  );
}
// Proof keys mix an exact provider-specific coordinate with the established
// work AND edition placement. A matching name or episode number is never a
// proof. Neither opaque IDs nor candidate values enter the cache keys.
function proofs(
  packet: NonNullable<ReturnType<typeof nika>>,
  identity: CatalogIdentity
) {
  return packet.candidateKeys.map((v) =>
    createHash('sha256')
      .update(
        JSON.stringify([
          v,
          identity.key,
          identity.member.season,
          identity.member.firstEpisode,
        ])
      )
      .digest('hex')
  );
}
export function catalogNikaProofs(
  item: MetaPreview,
  records: readonly AnimeRecord[],
  identity: CatalogIdentity
): string[] {
  const packet = nika(item.id);
  if (
    !packet ||
    (!packet.mal && !packet.anilist) ||
    identity.member.numbering !== 'entry'
  )
    return [];
  const accepted = new Set(proofs(packet, identity));
  if (!Array.isArray(item.videos)) return [...accepted];
  for (const video of item.videos.slice(0, 256)) {
    if (!video || typeof video !== 'object' || typeof video.id !== 'string')
      continue;
    const data = nika(video.id);
    if (
      !data ||
      (!data.mal && !data.anilist) ||
      (data.mal && data.mal !== packet.mal) ||
      (data.anilist && data.anilist !== packet.anilist) ||
      (data.year && packet.year && data.year !== packet.year) ||
      !catalogEpisodeCoordinate(identity.member, data.season, data.episode)
    )
      continue;
    for (const proof of proofs(data, identity)) accepted.add(proof);
  }
  return [...accepted].slice(0, 128);
}
// Some Nika search responses carry a MAL ID and year for one season
// alongside the AniList ID of a different season of that same show. Only
// propose the MAL placement if both public parents agree. The caller must
// also find an exact provider candidate already proved for that placement.
export function nikaAliasCandidate(
  item: MetaPreview,
  records: readonly AnimeRecord[]
) {
  const packet = nika(item.id);
  if (!packet || !packet.candidateKeys.length) return;
  if (!packet.mal && !packet.anilist) {
    const candidate = identifyCatalogWork(item, records, undefined, true);
    if (
      candidate &&
      catalogEpisodeCoordinate(candidate.member, packet.season, packet.episode)
    )
      return candidate;
    return;
  }
  if (
    !packet.mal ||
    !packet.anilist ||
    !packet.year ||
    packet.year !== catalogYear(item) ||
    packet.episode ||
    packet.season ||
    keysFor(item).bad ||
    !isTitle(item) ||
    item.type === 'movie'
  )
    return;
  const byMal = records.filter((r) => Number(r.ids.malId) === packet.mal);
  const byAni = records.filter(
    (r) => Number(r.ids.anilistId) === packet.anilist
  );
  if (byMal.length !== 1 || byAni.length !== 1) return;
  const a = byMal[0],
    b = byAni[0];
  if (
    a.rid === b.rid ||
    a.type !== 'TV' ||
    b.type !== 'TV' ||
    a.animeSeason?.year !== packet.year ||
    !a.ids.imdbId ||
    !a.ids.themoviedbId ||
    a.ids.imdbId !== b.ids.imdbId ||
    a.ids.themoviedbId !== b.ids.themoviedbId ||
    !placement(a) ||
    !placement(b) ||
    placement(a)?.season === placement(b)?.season
  )
    return;
  const identity = identifyCatalogWork({ ...item, id: 'mal:' + packet.mal }, [
    a,
  ]);
  if (!identity) return;
  return { ...identity, member: { ...identity.member, id: item.id } };
}

export function possibleNikaAlias(
  item: MetaPreview,
  records: readonly AnimeRecord[]
): string[] {
  const candidate = nikaAliasCandidate(item, records);
  return candidate ? proofs(nika(item.id)!, candidate) : [];
}
