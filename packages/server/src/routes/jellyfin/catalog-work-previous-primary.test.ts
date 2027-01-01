import { expect, it, vi } from 'vitest';
import type { CatalogMember, CatalogWork, ParsedMeta } from '@aiostreams/core';
import {
  catalogDescriptorAliases,
  catalogPlayTargets,
  composeCatalogMeta,
  mergedEpisode,
} from './catalog-work-meta.js';
vi.mock('@aiostreams/core', () => ({ hasProgrammeVideos: () => false }));

const old: CatalogMember = {
  type: 'series',
  id: 'provider:old',
  numbering: 'show',
};
const next: CatalogMember = { ...old, id: 'tt1234567' };
const sibling: CatalogMember = {
  type: 'anime',
  id: 'provider:entry',
  numbering: 'entry',
  season: 2,
  firstEpisode: 1,
};
const episode = (parent: CatalogMember, id: string, season = 2, n = 7) => ({
  k: 'episode' as const,
  t: parent.type,
  i: parent.id,
  v: id,
  s: season,
  e: n,
});
type Video = NonNullable<ParsedMeta['videos']>[number];
const video = (id: string, season: number, n: number): Video => ({
  id,
  season,
  episode: n,
  title: id,
});
const raw = (member: CatalogMember, videos: Video[]) => ({
  member,
  meta: { id: member.id, type: member.type, name: 'Catalog title', videos },
});
const work = (
  primary: CatalogMember,
  members: CatalogMember[]
): CatalogWork => ({
  key: 'series:tt1234567',
  primary,
  members,
});

it('resolves the exact descriptor emitted under an earlier representative after a better one arrives', () => {
  const previous = composeCatalogMeta(work(old, [old, sibling]), [
    raw(old, []),
    raw(sibling, [video('entry-seven', 1, 7)]),
  ])!;
  const displayed = previous.videos![0];
  const bookmark = episode(
    old,
    displayed.id,
    displayed.season!,
    displayed.episode!
  );
  // The raw sibling declared S01E07. Under the earlier parent the visible
  // link was S02E07, and neither the parent nor the video remains primary.
  expect(bookmark).toEqual(episode(old, 'entry-seven'));
  const richer = composeCatalogMeta(work(next, [next, old, sibling]), [
    raw(old, []),
    raw(sibling, [video('entry-seven', 1, 7)]),
    raw(next, [video('canonical-seven', 2, 7)]),
  ])!;
  expect(mergedEpisode(richer, bookmark)?.id).toBe('canonical-seven');
  expect(catalogPlayTargets(richer, bookmark)?.map((r) => r.videoId)).toEqual([
    'canonical-seven',
    'entry-seven',
  ]);
  const family = catalogDescriptorAliases(richer, bookmark);
  expect(family?.representative).toEqual(episode(next, 'canonical-seven'));
  expect(family?.aliases).toContainEqual(bookmark);
  expect(family?.aliases).toContainEqual(episode(sibling, 'entry-seven', 1));

  for (const invalid of [
    episode(old, 'entry-seven', 1),
    episode(old, 'entry-seven', 2, 8),
    episode(old, 'unknown'),
    episode({ ...old, id: 'another-work' }, 'entry-seven'),
    episode({ ...old, type: 'movie' }, 'entry-seven'),
  ]) {
    expect(mergedEpisode(richer, invalid)).toBeUndefined();
    expect(catalogPlayTargets(richer, invalid)).toBeUndefined();
    expect(catalogDescriptorAliases(richer, invalid)).toBeUndefined();
  }
});
it('does not choose between distinct episodes that reused a video ID when both coordinate meanings fit', () => {
  const ambiguous = composeCatalogMeta(work(next, [next, sibling]), [
    raw(next, [video('reused', 1, 7)]),
    raw(sibling, [video('reused', 1, 7)]),
  ])!;
  // This can be the raw entry's local S01E07 (canonical S02E07) or a
  // previously composed S01E07. The descriptor alone cannot tell which.
  const conflict = episode(sibling, 'reused', 1);
  expect(mergedEpisode(ambiguous, conflict)).toBeUndefined();
  expect(catalogPlayTargets(ambiguous, conflict)).toBeUndefined();
  expect(catalogDescriptorAliases(ambiguous, conflict)).toBeUndefined();
  expect(mergedEpisode(ambiguous, episode(next, 'reused', 2))?.season).toBe(2);
  expect(
    catalogDescriptorAliases(ambiguous, episode(next, 'reused', 2))?.aliases
  ).not.toContainEqual(conflict);
  expect(mergedEpisode(ambiguous, episode(next, 'reused', 1))?.season).toBe(1);
});
it('refuses same-coordinate opaque videos from separate unnumbered slots instead of picking the first', () => {
  const unnumbered = { id: 'trailer', title: 'Unnumbered item' };
  const another = { ...old, id: 'provider:other' };
  const meta = composeCatalogMeta(work(next, [next, old, another]), [
    raw(next, []),
    raw(old, [unnumbered]),
    raw(another, [unnumbered]),
  ])!;
  expect(mergedEpisode(meta, episode(next, 'trailer', 1, 1))).toBeUndefined();
});

it('keeps the saved state separate when the representative itself would be ambiguous', () => {
  const alias = { ...old, id: 'provider:alias' };
  const meta = composeCatalogMeta(work(sibling, [sibling, old, alias]), [
    raw(sibling, [video('reused', 1, 7)]),
    raw(old, [video('reused', 1, 7)]),
    raw(alias, [video('unique', 1, 7)]),
  ])!;
  const unambiguous = episode(alias, 'unique', 1);
  expect(mergedEpisode(meta, unambiguous)?.season).toBe(1);
  expect(
    catalogPlayTargets(meta, unambiguous)?.map((route) => route.videoId)
  ).toEqual(['reused', 'unique']);
  expect(catalogDescriptorAliases(meta, unambiguous)).toBeUndefined();
});
