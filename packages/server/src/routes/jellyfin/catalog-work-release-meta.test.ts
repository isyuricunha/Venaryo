import { expect, it, vi } from 'vitest';
// The core's strict packet/official-placement parser is tested separately.
// Here its bounded result is the contract consumed by metadata composition.
const coordinates = vi.hoisted(
  () => new Map<string, { season: number; episode: number }>()
);
vi.mock('@aiostreams/core', () => ({
  hasProgrammeVideos: () => false,
  catalogMemberReleaseCoordinate: (m: { id: string }) => coordinates.get(m.id),
}));
import type { CatalogMember, CatalogWork, ParsedMeta } from '@aiostreams/core';
import {
  catalogDescriptorAliases,
  catalogPlayTargets,
  composeCatalogMeta,
  mergedEpisode,
} from './catalog-work-meta.js';

type Video = NonNullable<ParsedMeta['videos']>[number];
const root: CatalogMember = {
  type: 'series',
  id: 'tt1234567',
  numbering: 'show',
};
const release = (season: number, edition: number): CatalogMember => {
  const id = 'zeusanime2:fixture-' + season + '-' + edition;
  coordinates.set(id, { season: 2, episode: 7 });
  return { type: 'series', numbering: 'entry', season: 2, firstEpisode: 1, id };
};
const raw = (member: CatalogMember, videos: Video[], id = member.id) => ({
  member,
  meta: { type: member.type, id, name: 'Fixture Season Two', videos },
});
const video = (id: string, season?: number, episode?: number): Video => ({
  id,
  season,
  episode,
  title: id,
});
const ep = (member: CatalogMember, v: string, s: number, e: number) => ({
  k: 'episode' as const,
  t: member.type,
  i: member.id,
  v,
  s,
  e,
});
const group = (...members: CatalogMember[]): CatalogWork => ({
  key: 'series:tt1234567',
  primary: root,
  members: [root, ...members],
});

it('accepts local or official release coordinates and keeps both editions without changing the original metadata', () => {
  const dub = release(1, 1),
    sub = release(2, 0);
  const local = raw(dub, [
    video('dubbed-seven', 1, 7),
    video('wrong-episode', 1, 8),
  ]);
  const official = raw(sub, [
    video('subbed-seven', 2, 7),
    video('wrong-season', 3, 7),
  ]);
  const meta = composeCatalogMeta(group(dub, sub), [
    raw(root, []),
    local,
    official,
  ])!;
  expect(meta.videos?.map((v) => [v.season, v.episode])).toEqual([[2, 7]]);
  expect(
    catalogPlayTargets(meta, ep(root, 'dubbed-seven', 2, 7))?.map(
      (r) => r.videoId
    )
  ).toEqual(['dubbed-seven', 'subbed-seven']);
  expect(mergedEpisode(meta, ep(dub, 'dubbed-seven', 1, 7))?.season).toBe(2);
  expect(mergedEpisode(meta, ep(sub, 'subbed-seven', 2, 7))?.season).toBe(2);
  expect(
    catalogDescriptorAliases(meta, ep(dub, 'wrong-episode', 1, 8))
  ).toBeUndefined();
  expect(
    catalogPlayTargets(meta, ep(sub, 'wrong-season', 3, 7))
  ).toBeUndefined();
  expect(local.meta.videos).toHaveLength(2);
});
it('does not borrow a different release ID for the same episode and title', () => {
  const dub = release(1, 1),
    sub = release(1, 0);
  const meta = composeCatalogMeta(group(dub, sub), [
    raw(root, []),
    raw(dub, [video('wrong-edition', 1, 7)], sub.id),
    raw(sub, [video('declared', 1, 7)]),
  ])!;
  expect(
    catalogPlayTargets(meta, ep(root, 'declared', 2, 7))?.map((r) => r.videoId)
  ).toEqual(['declared']);
  expect(mergedEpisode(meta, ep(dub, 'wrong-edition', 1, 7))).toBeUndefined();
});
it('keeps missing episode coordinates and malformed release evidence out of the group, not ordinary members', () => {
  const good = release(1, 1),
    malformed = { ...good, id: 'zeusanime2:not-a-packet' };
  const meta = composeCatalogMeta(group(good, malformed), [
    raw(root, [video('ordinary', 3, 2)]),
    raw(good, [
      video('missing-season', undefined, 7),
      video('missing-episode', 2),
      video('unnumbered'),
    ]),
    raw(malformed, [video('unverified', 2, 7)]),
  ])!;
  expect(meta.videos?.map((v) => v.id)).toEqual(['ordinary']);
  expect(
    catalogPlayTargets(meta, ep(root, 'ordinary', 3, 2))?.map((r) => r.videoId)
  ).toEqual(['ordinary']);
  expect(
    catalogPlayTargets(meta, ep(malformed, 'unverified', 2, 7))
  ).toBeUndefined();
});
