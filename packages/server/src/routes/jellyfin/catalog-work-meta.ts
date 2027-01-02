import type {
  CatalogMember,
  CatalogSeasonLayout,
  CatalogSeasonSplit,
  CatalogWork,
  ContentDescriptor,
  ParsedMeta,
  ParsedStream,
} from '@aiostreams/core';
import {
  catalogMemberReleaseCoordinate,
  hasProgrammeVideos,
} from '@aiostreams/core';

type Video = NonNullable<ParsedMeta['videos']>[number];
type Episode = Extract<ContentDescriptor, { k: 'episode' }>;
export interface RawWorkMeta {
  member: CatalogMember;
  meta: ParsedMeta;
}
export interface WorkPlayTarget {
  type: string;
  videoId: string;
  streams?: ParsedStream[];
}
interface EpisodeRoute {
  member: CatalogMember;
  video: Video;
  season: number;
  episode: number;
}
interface Slot {
  video: Video;
  season: number;
  episode: number;
  routes: EpisodeRoute[];
}
interface Projection {
  work: CatalogWork;
  membersById: Map<string, CatalogMember>;
  inputs: RawWorkMeta[];
  slots: Slot[];
  slotsByVideo?: Map<string, Slot[]>;
}
// Routing data is not a public DTO field. Providers cannot manufacture it by
// returning a JSON property of the same name.
const projections = new WeakMap<ParsedMeta, Projection>();

function memberKey(type: string, id: string) {
  return JSON.stringify([type, id]);
}

function same(
  a: { type: string; id: string },
  b: { type: string; id: string }
) {
  return a.type === b.type && a.id === b.id;
}
function numbered(value: unknown, minimum: number): value is number {
  return (
    typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum
  );
}

function seasonSplits(
  layout: CatalogSeasonLayout,
  member: CatalogMember,
  videos: readonly Video[]
) {
  if (
    member.numbering !== 'show' &&
    !(member.id.startsWith('afhd:') && member.season === 1)
  )
    return [];
  const episodes = new Map<number, Set<number>>();
  for (const video of videos) {
    const season = video.season ?? 1;
    if (!video.id || !numbered(video.episode, 1)) continue;
    const row = episodes.get(season);
    if (row) row.add(video.episode);
    else episodes.set(season, new Set([video.episode]));
  }
  return layout.splits.filter(
    ({ sourceSeason, season, firstEpisode, laterSeasons }) => {
      const source = episodes.get(sourceSeason);
      return (
        !episodes.has(season) &&
        source?.has(firstEpisode - 1) &&
        source.has(firstEpisode) &&
        laterSeasons.every((later) => episodes.has(later))
      );
    }
  );
}

/** Cold paths may have verified public metadata before the scoped index has a work. */
export function projectStandaloneSeasonLayout(
  type: string,
  id: string,
  meta: ParsedMeta,
  layout: CatalogSeasonLayout
) {
  if (
    meta.type !== type ||
    !layout.ids.includes(id) ||
    !layout.ids.includes(meta.id)
  )
    return;
  const member: CatalogMember = { type, id, numbering: 'show' };
  const work: CatalogWork = {
    key: 'series:' + id,
    primary: member,
    members: [member],
  };
  if (!seasonSplits(layout, member, meta.videos ?? []).length) return;
  return composeCatalogMeta(work, [{ member, meta: { ...meta, id } }], layout);
}

function memberSeason(member: CatalogMember, season: number): number {
  // A season-scoped provider commonly calls every entry S01. Never translate
  // specials, an already absolute season, or a provider's other seasons.
  return member.numbering === 'entry' &&
    season === 1 &&
    numbered(member.season, 1)
    ? member.season
    : season;
}
function coordinates(
  member: CatalogMember,
  video: Video,
  splits?: readonly CatalogSeasonSplit[]
) {
  if (
    !numbered(video.episode, 1) ||
    (video.season != null && !numbered(video.season, 0))
  )
    return;
  const local = video.season ?? 1;
  const episodeInFeed = video.episode;
  const split = splits?.find(
    ({ sourceSeason, firstEpisode, lastEpisode }) =>
      sourceSeason === local &&
      episodeInFeed >= firstEpisode &&
      (lastEpisode == null || episodeInFeed <= lastEpisode)
  );
  if (split)
    return {
      season: split.season,
      episode: episodeInFeed - split.firstEpisode + 1,
      local,
      localEpisode: episodeInFeed,
    };
  const season = memberSeason(member, local);
  const offset =
    member.numbering === 'entry' &&
    local === 1 &&
    numbered(member.firstEpisode, 1)
      ? member.firstEpisode - 1
      : 0;
  const episode = video.episode + offset;
  if (!Number.isSafeInteger(episode)) return;
  return { season, episode, local, localEpisode: video.episode };
}
function isSingleRelease(id: string): boolean {
  return id.startsWith('zeusanime2:');
}

function restrictReleaseGrid(row: RawWorkMeta): RawWorkMeta {
  const { member, meta } = row;
  if (!isSingleRelease(member.id)) return row;
  const expected = catalogMemberReleaseCoordinate(member);
  // A release only proves its own episode. An otherwise verified sibling's
  // metadata cannot attest this release's edition. Never infer coordinates
  // by list position or import an unrelated entry from a full returned grid.
  const videos =
    expected && same(member, meta)
      ? (meta.videos ?? []).filter((v) => {
          if (!numbered(v.season, 1)) return false;
          const slot = coordinates(member, v);
          return (
            slot?.season === expected.season &&
            slot.episode === expected.episode
          );
        })
      : [];
  // Retain a projected title even when its scoped release has no admissible
  // video. An empty grid is not permission to fall back to the rejected list.
  return { member, meta: { ...meta, videos } };
}

export function composeCatalogMeta(
  work: CatalogWork,
  rows: readonly RawWorkMeta[],
  layout?: CatalogSeasonLayout
): ParsedMeta | null {
  // Only inputs fetched under the current viewer's real descriptors. A provider
  // can emit another ID; accept it only if that descriptor is another member
  // of the same proven group, not because its name resembles this title.
  const membersById = new Map(
    work.members.map((member) => [memberKey(member.type, member.id), member])
  );
  const inputs = rows.filter(({ member, meta }) => {
    if (
      !membersById.has(memberKey(member.type, member.id)) ||
      meta.collection ||
      hasProgrammeVideos(meta)
    )
      return false;
    if (
      meta.type === member.type &&
      (meta.id === member.id ||
        (member.numbering === 'show' &&
          member.tmdbId &&
          meta.id === 'tmdb:' + member.tmdbId))
    )
      return true;
    const alias = membersById.get(memberKey(meta.type, meta.id));
    return (
      alias &&
      alias.numbering === member.numbering &&
      alias.season === member.season &&
      alias.firstEpisode === member.firstEpisode
    );
  });
  if (!inputs.length) return null;
  const sorted = inputs
    .map(restrictReleaseGrid)
    .sort(
      (a, b) =>
        Number(same(b.member, work.primary)) -
        Number(same(a.member, work.primary))
    );
  const first = sorted[0].meta;
  const projected: ParsedMeta = {
    ...first,
    type: work.primary.type,
    id: work.primary.id,
  };
  const slots: Slot[] = [];
  if (work.primary.type !== 'movie') {
    const bySlot = new Map<string, Slot>();
    const unnumbered = new Map<string, Slot>();
    const seasonLayout =
      work.key.startsWith('series:') && layout?.ids.includes(work.key.slice(7))
        ? layout
        : undefined;
    for (const { member, meta } of sorted) {
      const rawVideos = meta.videos ?? [];
      const splits =
        seasonLayout && seasonSplits(seasonLayout, member, rawVideos);
      for (const [index, v] of rawVideos.entries()) {
        if (!v.id) continue;
        const coord = coordinates(member, v, splits);
        if (!coord) {
          // Don't infer that video #2 in two different lists is the same cut.
          // Retain the original id; it may have no episode number at all.
          const key = JSON.stringify([member.type, member.id, v.id]);
          const local = numbered(v.season, 0) ? v.season : 1;
          const localEpisode = numbered(v.episode, 0) ? v.episode : index + 1;
          const season = memberSeason(member, local);
          // Preserve this raw route, but never use an inferred position as
          // proof that two opaque listings describe the same episode.
          if (!unnumbered.has(key))
            unnumbered.set(key, {
              video: { ...v, season, episode: localEpisode },
              season,
              episode: localEpisode,
              routes: [
                { member, video: v, season: local, episode: localEpisode },
              ],
            });
          continue;
        }
        const { season, episode, local, localEpisode } = coord;
        const key = `${season}:${episode}`;
        let slot = bySlot.get(key);
        if (!slot) {
          const video = { ...v, season, episode };
          slot = { video, season, episode, routes: [] };
          slots.push(slot);
          bySlot.set(key, slot);
        }
        if (
          !slot.routes.some(
            (r) => same(r.member, member) && r.video.id === v.id
          )
        ) {
          slot.routes.push({
            member,
            video: v,
            season: local,
            episode: localEpisode,
          });
        }
      }
    }
    slots.push(...unnumbered.values());
    projected.videos = slots.map((s) => s.video);
  }
  projections.set(projected, { work, membersById, inputs: sorted, slots });
  return projected;
}

function videoSlots(p: Projection) {
  // Index declared video IDs once per composed grid, rather than rescanning an
  // entire series for each saved episode or enumerating all member/ID pairs.
  if (!p.slotsByVideo) {
    const byVideo = new Map<string, Slot[]>();
    for (const slot of p.slots) {
      for (const route of slot.routes) {
        const id = route.video.id;
        const slots = byVideo.get(id);
        if (!slots) byVideo.set(id, [slot]);
        else if (slots.at(-1) !== slot) slots.push(slot);
      }
    }
    p.slotsByVideo = byVideo;
  }
  return p.slotsByVideo;
}
export function catalogRejectsRawEpisodeFallback(meta: ParsedMeta, d: Episode) {
  const p = projections.get(meta);
  return p != null && (videoSlots(p).has(d.v) || isSingleRelease(d.i));
}
function findSlot(p: Projection, d: Episode): Slot | undefined {
  // Any verified member may have been the representative of an earlier
  // partial grid, but a matching video ID or episode number alone is not proof.
  if (!p.membersById.has(memberKey(d.t, d.i))) return;
  let match: Slot | undefined;
  for (const slot of videoSlots(p).get(d.v) ?? []) {
    if (
      (d.s === slot.season && d.e === slot.episode) ||
      slot.routes.some(
        (r) =>
          r.member.type === d.t &&
          r.member.id === d.i &&
          r.video.id === d.v &&
          r.season === d.s &&
          r.episode === d.e
      )
    ) {
      // A provider may reuse an opaque ID. Never pick an episode by order
      // when its local and display coordinates point at different slots.
      if (match) return;
      match = slot;
    }
  }
  return match;
}
export const metaIsProjected = (meta: ParsedMeta) => projections.has(meta);
export function mergedEpisode(meta: ParsedMeta, d: Episode) {
  const p = projections.get(meta);
  return p ? findSlot(p, d)?.video : undefined;
}
export function mergedSeason(
  meta: ParsedMeta,
  type: string,
  id: string,
  local: number
) {
  const member = projections.get(meta)?.membersById.get(memberKey(type, id));
  if (!member) return local;
  if (
    meta.id === id &&
    meta.type === type &&
    projections.get(meta)?.slots.some((s) => s.season === local)
  )
    return local;
  return memberSeason(member, local);
}
export function catalogPlayTargets(
  meta: ParsedMeta,
  d: ContentDescriptor
): WorkPlayTarget[] | undefined {
  const p = projections.get(meta);
  if (!p?.membersById.has(memberKey(d.t, d.i))) return;
  if (d.k === 'movie' && !d.p && p.work.primary.type === 'movie') {
    return p.inputs.map(({ member, meta: orig }) => {
      const videoId = orig.behaviorHints?.defaultVideoId || member.id;
      const streams = orig.videos?.find((v) => v.id === videoId)?.streams;
      return { type: member.type, videoId, ...(streams && { streams }) };
    });
  }
  if (d.k === 'episode')
    return findSlot(p, d)?.routes.map((r) => ({
      type: r.member.type,
      videoId: r.video.id,
      ...(r.video.streams && { streams: r.video.streams }),
    }));
}

export function catalogDescriptorAliases(
  meta: ParsedMeta,
  d: ContentDescriptor
):
  | { representative: ContentDescriptor; aliases: ContentDescriptor[] }
  | undefined {
  const p = projections.get(meta);
  if (!p?.membersById.has(memberKey(d.t, d.i))) return;
  const { primary, members } = p.work;
  if (d.k === 'movie' || d.k === 'series') {
    if (d.k === 'movie' && d.p) return;
    return {
      representative: { ...d, t: primary.type, i: primary.id },
      aliases: members.map((m) => ({ ...d, t: m.type, i: m.id })),
    };
  }
  if (d.k === 'episode') {
    const s = findSlot(p, d);
    if (!s) return;
    const representative: Episode = {
      k: 'episode',
      t: primary.type,
      i: primary.id,
      s: s.season,
      e: s.episode,
      v: s.video.id,
    };
    // Do not consolidate state under an unaddressable representative: a
    // reused ID on its own member's local grid may name a different episode.
    if (findSlot(p, representative) !== s) return;
    const aliases: Episode[] = s.routes.map((r) => ({
      k: 'episode',
      t: r.member.type,
      i: r.member.id,
      s: r.season,
      e: r.episode,
      v: r.video.id,
    }));
    // An earlier partial grid could use another route as its displayed
    // video under the same primary. Keep those bookmarks and watch rows.
    for (const r of s.routes) {
      if (
        !aliases.some(
          (a) =>
            a.i === primary.id &&
            a.t === primary.type &&
            a.v === r.video.id &&
            a.s === s.season &&
            a.e === s.episode
        )
      )
        aliases.push({ ...representative, v: r.video.id });
    }
    // Preserve the exact incoming bookmark too. A past grid could have used
    // an earlier representative with its sibling's video ID. Do not create a
    // Cartesian product of hypothetical aliases for every member and route.
    if (
      !aliases.some(
        (a) =>
          a.t === d.t &&
          a.i === d.i &&
          a.v === d.v &&
          a.s === d.s &&
          a.e === d.e
      )
    )
      aliases.push(d);
    // An ambiguous local/display alias must not transfer another episode's
    // stored state merely because its coordinates or opaque ID coincide.
    return {
      representative,
      aliases: aliases.filter((a) => findSlot(p, a) === s),
    };
  }
  if (d.k === 'season') {
    const season = mergedSeason(meta, d.t, d.i, d.s);
    const aliases: ContentDescriptor[] = [];
    for (const { member, meta: raw } of p.inputs) {
      const locals = new Set(
        (raw.videos ?? [])
          .map((v) => v.season ?? 1)
          .filter((s) => numbered(s, 0))
      );
      for (const local of locals)
        if (memberSeason(member, local) === season)
          aliases.push({ k: 'season', t: member.type, i: member.id, s: local });
    }
    if (
      p.slots.some((s) => s.season === season) &&
      !aliases.some(
        (a) =>
          a.t === primary.type &&
          a.i === primary.id &&
          a.k === 'season' &&
          a.s === season
      )
    )
      aliases.push({ k: 'season', t: primary.type, i: primary.id, s: season });
    if (
      !aliases.some(
        (a) => a.t === d.t && a.i === d.i && a.k === 'season' && a.s === d.s
      )
    )
      return;
    return {
      representative: {
        k: 'season',
        t: primary.type,
        i: primary.id,
        s: season,
      },
      aliases,
    };
  }
}
