import { expect, it, vi } from 'vitest';
import type { CatalogMember, CatalogWork, ParsedMeta } from '@aiostreams/core';
import {
  catalogDescriptorAliases,
  catalogPlayTargets,
  composeCatalogMeta,
  mergedEpisode,
  mergedSeason,
  projectStandaloneSeasonLayout,
} from './catalog-work-meta.js';
vi.mock('@aiostreams/core', () => ({ hasProgrammeVideos: () => false }));
const root: CatalogMember = {
  type: 'series',
  id: 'tmdb:207347',
  numbering: 'show',
};
const a: CatalogMember = {
  type: 'series',
  id: 'local-a',
  numbering: 'entry',
  season: 2,
  firstEpisode: 1,
};
const b: CatalogMember = { ...a, id: 'local-b' };
const work: CatalogWork = {
  key: 'series:tmdb:207347',
  primary: root,
  members: [root, a, b],
};
const v = (id: string, season: number, episode: number) => ({
  id,
  title: id,
  season,
  episode,
});
const raw = (
  member: CatalogMember,
  videos: NonNullable<ParsedMeta['videos']>
) => ({
  member,
  meta: { type: member.type, id: member.id, name: 'same title', videos },
});
const ep = (i: string, v: string, s: number, e: number) => ({
  k: 'episode' as const,
  t: 'series',
  i,
  v,
  s,
  e,
});
it('preserves S01E12 while combining S02E12, local S01E12 and explicitly numbered S02E12', () => {
  const input = [
    raw(root, [v('old', 1, 12), v('premiere', 2, 1), v('new', 2, 12)]),
    raw(a, [v('dub', 1, 12)]),
    raw(b, [v('sub', 2, 12)]),
  ];
  const meta = composeCatalogMeta(work, input)!;
  expect(meta.videos?.map((x) => [x.id, x.season, x.episode])).toEqual([
    ['old', 1, 12],
    ['premiere', 2, 1],
    ['new', 2, 12],
  ]);
  expect(mergedEpisode(meta, ep(a.id, 'dub', 1, 12))?.id).toBe('new');
  expect(
    catalogPlayTargets(meta, ep(root.id, 'new', 2, 12))?.map((r) => r.videoId)
  ).toEqual(['new', 'dub', 'sub']);
  expect(
    catalogPlayTargets(meta, ep(root.id, 'old', 1, 12))?.map((r) => r.videoId)
  ).toEqual(['old']);
  expect(catalogPlayTargets(meta, ep(root.id, 'dub', 1, 12))).toBeUndefined();
  expect(
    catalogPlayTargets(meta, ep('unrelated', 'new', 2, 12))
  ).toBeUndefined();
  expect(mergedSeason(meta, a.type, a.id, 1)).toBe(2);
  expect(input[1].meta.videos?.[0].season).toBe(1);
});
it('accepts an earlier emitted canonical episode ID after enriching metadata or reordering siblings', () => {
  const initial = composeCatalogMeta(work, [
    raw(root, []),
    raw(a, [v('dub', 1, 12)]),
    raw(b, [v('sub', 2, 12)]),
  ])!;
  const id = ep(root.id, initial.videos![0].id, 2, 12);
  const enriched = composeCatalogMeta(work, [
    raw(b, [v('sub', 2, 12)]),
    raw(root, [v('display-now', 2, 12)]),
    raw(a, [v('dub', 1, 12)]),
  ])!;
  expect(catalogDescriptorAliases(enriched, id)?.representative).toEqual(
    ep(root.id, 'display-now', 2, 12)
  );
  expect(catalogPlayTargets(enriched, id)?.map((r) => r.videoId)).toEqual([
    'display-now',
    'sub',
    'dub',
  ]);
  expect(
    catalogDescriptorAliases(enriched, ep(root.id, 'wrong', 2, 12))
  ).toBeUndefined();
});
it('unions a partial season even when the primary has different coverage; never infers equality from list positions', () => {
  const p = { ...root, id: 'tmdb:297903' },
    m = { ...a, season: 1 },
    n = { ...b, season: 1 };
  const group = { key: 'series:tmdb:297903', primary: p, members: [p, m, n] };
  const out = composeCatalogMeta(group, [
    raw(p, [v('1', 1, 1)]),
    raw(m, [v('7', 1, 7), { id: 'opaque-a', title: 'Not numbered' }]),
    raw(n, [v('10', 1, 10), { id: 'opaque-b', title: 'Not numbered' }]),
  ])!;
  expect(out.videos?.map((x) => x.id)).toEqual([
    '1',
    '7',
    '10',
    'opaque-a',
    'opaque-b',
  ]);
  expect(
    catalogPlayTargets(out, ep(p.id, '7', 1, 7))?.map((x) => x.videoId)
  ).toEqual(['7']);
});
it('ignores a mismatched descriptor type, foreign work or collection and keeps movie edition targets scoped', () => {
  const wrong = raw(a, [v('bad', 1, 12)]);
  wrong.meta.type = 'movie';
  expect(
    composeCatalogMeta(work, [wrong, raw({ ...b, id: 'unrelated' }, [])])
  ).toBeNull();
  const first = { type: 'movie', id: 'tt11111', numbering: 'show' as const };
  const other = { ...first, id: 'tmdb:22' };
  const film = composeCatalogMeta(
    { key: 'movie:imdb:tt11111', primary: first, members: [first, other] },
    [raw(first, []), raw(other, [])]
  )!;
  expect(
    catalogPlayTargets(film, { k: 'movie', t: first.type, i: first.id })?.map(
      (t) => t.videoId
    )
  ).toEqual(['tt11111', 'tmdb:22']);
  expect(
    catalogPlayTargets(film, {
      k: 'movie',
      t: first.type,
      i: first.id,
      p: 'boxset',
    })
  ).toBeUndefined();
});

it('maps the continuous Blue Box grid to 25 + 12 and resolves the old absolute links', () => {
  const show = { ...root, id: 'tt32639706', tmdbId: '207347' };
  const group = { key: 'series:tt32639706', primary: show, members: [show, a] };
  const feed = raw(
    show,
    Array.from({ length: 37 }, (_, i) => v('abs' + (i + 1), 1, i + 1))
  );
  feed.meta.id = 'tmdb:207347';
  const layout = {
    ids: ['tt32639706', 'tmdb:207347'],
    splits: [
      {
        sourceSeason: 1,
        firstEpisode: 26,
        lastEpisode: 37,
        season: 2,
        laterSeasons: [],
      },
    ],
  };
  const meta = composeCatalogMeta(
    group,
    [feed, raw(a, [v('sub', 1, 12)])],
    layout
  )!;
  expect(meta.videos).toHaveLength(37);
  expect(meta.videos?.filter((x) => x.season === 1)).toHaveLength(25);
  const legacy = ep(show.id, 'abs37', 1, 37);
  expect(mergedEpisode(meta, legacy)).toMatchObject({ season: 2, episode: 12 });
  expect(catalogPlayTargets(meta, legacy)?.map((t) => t.videoId)).toEqual([
    'abs37',
    'sub',
  ]);
  expect(
    catalogPlayTargets(meta, ep(show.id, 'abs12', 1, 12))?.map((t) => t.videoId)
  ).toEqual(['abs12']);
  const other = composeCatalogMeta(
    { ...group, key: 'series:tt12345' },
    [feed],
    layout
  )!;
  expect(other.videos?.at(-1)?.season).toBe(1);
});

it('restores Shangri-La Frontier season two on a cold or grouped detail and preserves saved episodes', () => {
  const show = { ...root, id: 'tt28776190', tmdbId: '205050' };
  const feed = raw(show, [
    ...Array.from({ length: 50 }, (_, i) =>
      v('continuous-' + (i + 1), 1, i + 1)
    ),
    v('later', 3, 1),
    v('special', 0, 1),
  ]);
  feed.meta.id = 'tmdb:205050';
  const layout = {
    ids: [show.id, feed.meta.id, 'tvdb:421855'],
    splits: [
      { sourceSeason: 1, firstEpisode: 26, season: 2, laterSeasons: [3] },
    ],
  };
  const grouped = composeCatalogMeta(
    { key: 'series:' + show.id, primary: show, members: [show, a] },
    [feed, raw(a, [v('second-season-dub', 1, 1)])],
    layout
  )!;
  const cold = projectStandaloneSeasonLayout(
    show.type,
    show.id,
    feed.meta,
    layout
  )!;
  const old = ep(show.id, 'continuous-26', 1, 26);
  const restored = ep(show.id, 'continuous-26', 2, 1);
  for (const meta of [grouped, cold]) {
    expect(meta.videos?.filter((video) => video.season === 1)).toHaveLength(25);
    expect(meta.videos?.filter((video) => video.season === 2)).toHaveLength(25);
    expect(
      meta.videos?.slice(-2).map((video) => [video.season, video.episode])
    ).toEqual([
      [3, 1],
      [0, 1],
    ]);
    expect(catalogDescriptorAliases(meta, old)?.representative).toEqual(
      restored
    );
    expect(catalogDescriptorAliases(meta, restored)?.aliases).toContainEqual(
      old
    );
    expect(
      mergedEpisode(meta, ep(show.id, 'continuous-50', 1, 50))
    ).toMatchObject({ season: 2, episode: 25 });
  }
  expect(
    catalogPlayTargets(grouped, restored)?.map((target) => target.videoId)
  ).toEqual(['continuous-26', 'second-season-dub']);
  expect(
    projectStandaloneSeasonLayout(show.type, 'tt12345', feed.meta, layout)
  ).toBeUndefined();
  expect(
    projectStandaloneSeasonLayout(
      show.type,
      show.id,
      {
        ...feed.meta,
        id: 'tmdb:123',
      },
      layout
    )
  ).toBeUndefined();
  expect(
    projectStandaloneSeasonLayout(
      show.type,
      show.id,
      {
        ...feed.meta,
        videos: [...feed.meta.videos!, v('already-numbered', 2, 1)],
      },
      layout
    )
  ).toBeUndefined();
  expect(
    projectStandaloneSeasonLayout(
      show.type,
      show.id,
      {
        ...feed.meta,
        videos: [v('later-26', 3, 26)],
      },
      layout
    )
  ).toBeUndefined();
});
