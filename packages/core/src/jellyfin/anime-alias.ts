import { inflateRawSync } from 'node:zlib';
import type { MetaPreview, ParsedMeta, UserData } from '../db/schemas.js';
import { AnimeRepository } from '../db/repositories/anime.js';
import type { AnimeRecord } from '../anime-database/types.js';
import { Cache } from '../utils/cache.js';
import { getSimpleTextHash } from '../utils/crypto.js';
import { userScopeKey } from '../utils/user-scope.js';
import { IdParser, type IdType } from '../utils/id-parser.js';
import type { AIOStreams } from '../main/index.js';

type Show = { type: IdType; value: number; year?: number; anilist?: number };
type Alias = { video: string; providers: string[] };
const cache = () =>
  Cache.getInstance<string, Alias>('anime-episode-alias-v1', 8192);
const key = (user: UserData, video: string) =>
  getSimpleTextHash(JSON.stringify([userScopeKey(user), video]));
export async function episodeAlias(user: UserData, video: string) {
  if (!user.uuid || !/^(tt\d+|tmdb:\d+|tvdb:\d+):\d+:\d+$/.test(video)) return;
  return cache()
    .get(key(user, video))
    .catch(() => undefined);
}

// Only read identity fields. Never interpret the embedded provider URLs.
function nikaFields(id: string) {
  if (id.length > 8192 || !/^nikaanime(?:v)?2:[\w-]+={0,2}$/.test(id)) return;
  try {
    const data = JSON.parse(
      inflateRawSync(Buffer.from(id.slice(id.indexOf(':') + 1), 'base64url'), {
        maxOutputLength: 32768,
      }).toString()
    );
    if (data.v === 1 && Number.isSafeInteger(data.m) && data.m > 0)
      return {
        mal: Number(data.m),
        year: Number(data.y),
        anilist: Number(data.a),
        season: Number(data.s),
        episode: Number(data.e),
      };
  } catch {
    return;
  }
}

export function seasonIdentity(id: string): Show | undefined {
  if (id.startsWith('nikaanime2:')) {
    const data = nikaFields(id);
    if (!data || data.episode !== 0 || data.season !== 0) return;
    return {
      type: 'malId',
      value: data.mal,
      year: data.year || undefined,
      anilist: data.anilist || undefined,
    };
  }
  const parsed = IdParser.parse(id, 'series');
  if (
    parsed &&
    !parsed.episode &&
    !parsed.season &&
    ['kitsuId', 'malId', 'anilistId', 'anidbId'].includes(parsed.type)
  )
    return { type: parsed.type, value: Number(parsed.value) };
}

export function parentSeason(
  show: Show,
  records: readonly AnimeRecord[],
  parent: string
) {
  if (records.length !== 1) return;
  const r = records[0];
  if (
    !['TV', 'ONA'].includes(r.type) ||
    Number(r.ids[show.type]) !== show.value ||
    (show.year && r.animeSeason?.year && show.year !== r.animeSeason.year) ||
    (show.anilist &&
      r.ids.anilistId &&
      Number(r.ids.anilistId) !== show.anilist)
  )
    return;
  const hint =
    parent === r.ids.imdbId
      ? { seasonNumber: r.imdb?.fromSeason, fromEpisode: r.imdb?.fromEpisode }
      : r.ids.themoviedbId && parent === 'tmdb:' + r.ids.themoviedbId
        ? r.tmdb
        : r.ids.thetvdbId && parent === 'tvdb:' + r.ids.thetvdbId
          ? r.tvdb
          : undefined;
  const season = hint?.seasonNumber;
  if (
    typeof season !== 'number' ||
    season < 1 ||
    (hint?.fromEpisode ?? 1) !== 1 ||
    r.imdb?.nonImdbEpisodes?.length
  )
    return;
  if (
    [r.imdb?.fromSeason, r.tmdb?.seasonNumber].some(
      (n) => n != null && n !== season
    )
  )
    return;
  return season;
}

export function pairEpisodes(
  parent: ParsedMeta,
  child: ParsedMeta,
  season: number
) {
  const original = parent.videos?.filter((v) => v.season === season) ?? [];
  const alternate = child.videos ?? [];
  if (
    !alternate.length ||
    alternate.length > 200 ||
    alternate.length !== original.length ||
    parent.collection ||
    child.collection
  )
    return;
  const nika = child.id.startsWith('nikaanime2:');
  const show = seasonIdentity(child.id);
  if (!show) return;
  const pairs = new Map<string, string>();
  const used = new Set<string>();
  for (const v of alternate) {
    if (
      !v.episode ||
      !Number.isInteger(v.episode) ||
      v.episode < 1 ||
      v.season !== season ||
      v.streams?.length ||
      !v.id ||
      used.has(v.id)
    )
      return;
    const matches = original.filter((e) => e.episode === v.episode);
    if (matches.length !== 1 || matches[0].streams?.length) return;
    const id = matches[0].id;
    if (
      !/^(tt\d+|tmdb:\d+|tvdb:\d+):\d+:\d+$/.test(id) ||
      !id.endsWith(':' + season + ':' + v.episode) ||
      pairs.has(id) ||
      id === v.id
    )
      return;
    if (nika) {
      const fields = nikaFields(v.id);
      if (
        !v.id.startsWith('nikaanimev2:') ||
        !fields ||
        fields.mal !== show.value ||
        fields.season !== season ||
        fields.episode !== v.episode
      )
        return;
    } else {
      const parsed = IdParser.parse(v.id, 'series');
      if (
        !parsed ||
        parsed.type !== show.type ||
        Number(parsed.value) !== show.value ||
        Number(parsed.episode) !== v.episode
      )
        return;
    }
    used.add(v.id);
    pairs.set(id, v.id);
  }
  return pairs;
}

// A search can only remove a card after routing every one of its episodes.
export async function mergeAnimeSeasons(
  engine: AIOStreams,
  items: MetaPreview[]
) {
  const candidates = items
    .filter(
      (i) =>
        i.type === 'series' &&
        !i.collection &&
        /^(?:nikaanime2|mal|kitsu|anilist|anidb):/.test(i.id)
    )
    .slice(0, 12)
    .flatMap((item) => {
      const identity = seasonIdentity(item.id);
      return identity ? [{ item, identity }] : [];
    });
  if (!candidates.length) return items;
  const parents = items.filter(
    (i) =>
      i.type === 'series' &&
      !i.collection &&
      /^(tt\d+|tmdb:\d+|tvdb:\d+)$/.test(i.id)
  );
  if (!parents.length || !engine.getUserData().uuid) return items;
  const records = await AnimeRepository.findSearchCandidates(
    candidates.map((c) => c.identity)
  );
  const hidden = new Set<MetaPreview>();
  const pending = new Map<string, Promise<ParsedMeta | null>>();
  function read(id: string) {
    if (!pending.has(id))
      pending.set(
        id,
        engine.getMeta('series', id).then((res) => res.data ?? null)
      );
    return pending.get(id)!;
  }
  const claimed = new Set<string>();
  const jobs = [];
  for (const { item, identity } of candidates) {
    const rows = records.get(identity.type + ':' + identity.value) ?? [];
    const matches = parents.flatMap((parent) => {
      const season = parentSeason(identity, rows, parent.id);
      return season ? [{ parent, season }] : [];
    });
    if (!matches.length) continue;
    const { parent, season } = matches[0];
    const slot = parent.id + ':' + season;
    if (claimed.has(slot)) continue;
    claimed.add(slot);
    jobs.push(
      (async () => {
        const [main, alt] = await Promise.all([read(parent.id), read(item.id)]);
        if (!main || !alt || alt.id !== item.id) return;
        // A show requested via IMDb may be returned under its TMDB ID.
        if (
          main.id !== parent.id &&
          parentSeason(identity, rows, main.id) !== season
        )
          return;
        const pairs = pairEpisodes(main, alt, season);
        if (!pairs) return;
        const record = rows[0];
        const roots = new Set([
          record.ids.imdbId,
          'tmdb:' + record.ids.themoviedbId,
          'tvdb:' + record.ids.thetvdbId,
        ]);
        const mapped = [];
        for (const [id, video] of pairs) {
          if (!roots.has(id.split(':').slice(0, -2).join(':'))) return;
          const providers = engine.alternateStreamProviders(id, video);
          if (!providers.length) return;
          mapped.push({ id, video, providers });
        }
        // Flush the batch before the search result can be opened.
        const last = mapped.pop()!;
        await Promise.all(
          mapped.map(({ id, video, providers }) =>
            cache().set(
              key(engine.getUserData(), id),
              { video, providers },
              86400
            )
          )
        );
        await cache().set(
          key(engine.getUserData(), last.id),
          { video: last.video, providers: last.providers },
          86400,
          true
        );
        hidden.add(item);
      })().catch(() => undefined)
    );
    if (jobs.length === 5) break;
  }
  if (!jobs.length) return items;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      Promise.all(jobs),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, 2000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
  return items.filter((i) => !hidden.has(i));
}
