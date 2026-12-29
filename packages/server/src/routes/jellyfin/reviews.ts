import { reviewTranslator, translationOptions } from './review-translation.js';
import { Router } from 'express';
import {
  Cache,
  config,
  IdParser,
  makeRequest,
  tmdbFor,
  type UserData,
} from '@aiostreams/core';
import { jf } from './context.js';
import { parseReviews, reviewQuery, type ReviewQuery } from './review-model.js';

const animeQuery = `query Reviews($id: Int!, $page: Int!) {
  Media(id: $id, type: ANIME) {
    reviews(page: $page, perPage: 10, sort: RATING_DESC) {
      pageInfo { hasNextPage }
      nodes { id score createdAt body(asHtml: false) user { name } }
    }
  }
}`;
type Page = ReturnType<typeof parseReviews>;
const pages = Cache.getInstance<string, Page>(
  'title-reviews-v1',
  256,
  'memory'
);
const pending = new Map<string, Promise<Page>>();

async function fetchPage(q: ReviewQuery, user: UserData): Promise<Page> {
  const { id, page, kind, source } = q;
  if (source === 'tmdb') {
    const tmdb = tmdbFor(user);
    if (!tmdb) return { items: [], more: false };
    const movieId = id.startsWith('tt')
      ? Number(await tmdb.convertToTmdbId(IdParser.parse(id, kind)!))
      : Number(id);
    return parseReviews(q, await tmdb.getReviews(kind, movieId, page));
  }
  const timeout = 7000;
  const clientId = config.metadata.trakt.clientId;
  if (source === 'trakt' && !clientId) return { items: [], more: false };
  const response =
    source === 'anilist'
      ? await makeRequest('https://graphql.anilist.co', {
          timeout,
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            query: animeQuery,
            variables: { id: Number(id), page },
          }),
        })
      : source === 'mal'
        ? await makeRequest(
            `https://api.jikan.moe/v4/anime/${id}/reviews?page=${page}&spoilers=true`,
            { timeout }
          )
        : await makeRequest(
            `https://api.trakt.tv/${kind === 'movie' ? 'movies' : 'shows'}/${id}/comments/likes?page=${page}&limit=50`,
            {
              timeout,
              headers: {
                'trakt-api-key': clientId!,
                'trakt-api-version': '2',
                'Content-Type': 'application/json',
              },
            }
          );
  if (response.status === 404) return { items: [], more: false };
  if (!response.ok) throw new Error('Reviews unavailable');
  return parseReviews(
    q,
    await response.json(),
    Number(response.headers.get('x-pagination-page-count'))
  );
}

async function loadPage(q: ReviewQuery, user: UserData) {
  if (
    (q.source === 'tmdb' && !tmdbFor(user)) ||
    (q.source === 'trakt' && !config.metadata.trakt.clientId)
  )
    return { items: [], more: false };
  const key = [q.source, q.kind, q.id, q.page].join(':');
  const cached = await pages.get(key);
  if (cached) return cached;
  const underway = pending.get(key);
  if (underway) return underway;
  if (pending.size >= 32) throw new Error('Review queue full');
  const task = fetchPage(q, user)
    .then(async (result) => {
      await pages.set(key, result, 1800);
      return result;
    })
    .finally(() => pending.delete(key));
  pending.set(key, task);
  return task;
}

const router: Router = Router({ mergeParams: true });
router.get(
  '/',
  jf(async (req, res, ctx) => {
    res.set('Cache-Control', 'private, no-store');
    const query = reviewQuery.safeParse(req.query);
    if (!query.success) {
      res.sendStatus(400);
      return;
    }
    try {
      res.json(await loadPage(query.data, ctx.userData));
    } catch {
      res.status(503).json({ Message: 'Reviews unavailable' });
    }
  })
);
const translateReview = reviewTranslator(
  Cache.getInstance<string, string>('review-translations-v1', 10000, 'sql')
);

// The client can select a review but cannot supply arbitrary text to Google.
router.post(
  '/Translation',
  jf(async (req, res, ctx) => {
    res.set('Cache-Control', 'private, no-store');
    const query = reviewQuery.safeParse(req.query);
    const options = translationOptions.safeParse(req.body);
    if (!query.success || !options.success) {
      res.sendStatus(400);
      return;
    }
    try {
      const page = await loadPage(query.data, ctx.userData);
      const review = page.items.find(
        (item) => item.revision === options.data.revision
      );
      if (!review) {
        res.sendStatus(404);
        return;
      }
      res.json({ text: await translateReview(review.text, options.data) });
    } catch {
      res.status(503).json({ Message: 'Translation unavailable' });
    }
  })
);
export default router;
