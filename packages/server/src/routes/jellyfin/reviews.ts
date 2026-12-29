import { createHash } from 'node:crypto';
import {
  reviewTranslator,
  reviewTranslationRetryAfter,
  translationOptions,
} from './review-translation.js';
import { Router } from 'express';
import {
  Cache,
  config,
  IdParser,
  makeRequest,
  parseRetryAfter,
  RateLimitedError,
  TMDBLookupHttpError,
  readBodyCapped,
  tmdbFor,
  type UserData,
} from '@aiostreams/core';
import { jf } from './context.js';
import {
  animeReviewRequest,
  parseReviews,
  reviewQuery,
  type ReviewQuery,
} from './review-model.js';
import {
  reviewPageLoader,
  pageWeight,
  ReviewsUnavailable,
  type PageEntry,
} from './review-pages.js';

const emptyPage = () => ({ items: [], more: false });
const load = reviewPageLoader(
  Cache.getInstance<string, PageEntry>(
    'title-reviews-v2',
    8 * 1024 * 1024,
    'memory',
    { clone: false, sizeOf: pageWeight }
  )
);

// Keys partition faults and in-flight requests by the actual configuration;
// never retain or log credentials themselves in the review cache.
function scopeFor(user: UserData, source: ReviewQuery['source']) {
  if (source !== 'tmdb') return 'server';
  const key = user.tmdbApiKey || config.metadata.tmdb.apiKey;
  const token = user.tmdbAccessToken || config.metadata.tmdb.accessToken;
  const secret = key || token;
  return secret
    ? createHash('sha256')
        .update(key ? 'key:' : 'token:')
        .update(secret)
        .digest('hex')
    : 'server';
}

function upstreamUnavailable(status: number, retryAfter: string | null) {
  if (status !== 429 && status !== 503) return undefined;
  const limited = status === 429;
  const header = parseRetryAfter(retryAfter);
  return new ReviewsUnavailable(
    Math.max(1, Math.min(86400, header ?? (limited ? 60 : 5))),
    limited || header != null
  );
}

async function loadPage(q: ReviewQuery, user: UserData) {
  const { id, page, kind, source } = q;
  const tmdb = source === 'tmdb' ? tmdbFor(user) : null;
  const clientId = config.metadata.trakt.clientId;
  if ((source === 'tmdb' && !tmdb) || (source === 'trakt' && !clientId))
    return emptyPage();
  return load(q, scopeFor(user, source), async () => {
    let response: Awaited<ReturnType<typeof makeRequest>>;
    try {
      if (source === 'tmdb' && tmdb) {
        const movieId = id.startsWith('tt')
          ? await tmdb.findTmdbId(IdParser.parse(id, kind)!)
          : id;
        if (!movieId) return emptyPage();
        response = await tmdb.getReviewsResponse(kind, Number(movieId), page);
      } else if (source === 'anilist') {
        response = await makeRequest('https://graphql.anilist.co', {
          timeout: 7000,
          method: 'POST',
          // Distinct titles share this one fixed GraphQL URL. This bounded
          // first-party lookup cannot recurse into a user-supplied callback.
          ignoreRecursion: true,
          redirect: 'manual',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(animeReviewRequest(id, page)),
        });
      } else {
        response = await makeRequest(
          `https://api.trakt.tv/${kind === 'movie' ? 'movies' : 'shows'}/${id}/comments/likes?page=${page}&limit=50`,
          {
            timeout: 7000,
            redirect: 'manual',
            headers: {
              'trakt-api-key': clientId!,
              'trakt-api-version': '2',
              'Content-Type': 'application/json',
            },
          }
        );
      }
    } catch (error) {
      // The shared transport can refuse work during an existing 429 cooldown.
      if (error instanceof RateLimitedError)
        throw new ReviewsUnavailable(error.retryAfterSeconds, true);
      if (error instanceof TMDBLookupHttpError) {
        const retry = upstreamUnavailable(error.status, error.retryAfter);
        if (retry) throw retry;
      }
      throw error;
    }
    try {
      if (response.status === 404) return emptyPage();
      const retry = upstreamUnavailable(
        response.status,
        response.headers.get('retry-after')
      );
      if (retry) throw retry;
      if (!response.ok) throw new Error('Reviews unavailable');
      const bytes = await readBodyCapped(response, 512 * 1024);
      return parseReviews(
        q,
        JSON.parse(bytes.toString('utf8')),
        Number(response.headers.get('x-pagination-page-count'))
      );
    } finally {
      // Release error, oversized, and empty (404) responses as well as successful ones.
      await response.body?.cancel().catch(() => {});
    }
  });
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
      const page = await loadPage(query.data, ctx.userData);
      if (!res.destroyed) res.json(page);
    } catch (error) {
      if (error instanceof ReviewsUnavailable)
        res.set('Retry-After', String(error.retryAfter));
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
    const controller = new AbortController();
    const onClose = () => controller.abort();
    res.once('close', onClose);
    try {
      if (res.destroyed) return;
      // The page may be shared with other viewers. A disconnected caller
      // cannot cancel their lookup or start a new translation after leaving.
      const page = await loadPage(query.data, ctx.userData);
      if (controller.signal.aborted) return;
      const review = page.items.find(
        (item) => item.revision === options.data.revision
      );
      if (!review) {
        res.sendStatus(404);
        return;
      }
      const text = await translateReview(review.text, options.data, {
        viewer: ctx.userId,
        signal: controller.signal,
      });
      if (!controller.signal.aborted) res.json({ text });
    } catch (error) {
      if (controller.signal.aborted || res.destroyed) return;
      const retry =
        error instanceof ReviewsUnavailable
          ? error.retryAfter
          : reviewTranslationRetryAfter(error);
      if (retry !== undefined) res.set('Retry-After', String(retry));
      res.status(503).json({ Message: 'Translation unavailable' });
    } finally {
      res.off('close', onClose);
    }
  })
);
export default router;
