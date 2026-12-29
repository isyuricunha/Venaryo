import { createHash } from 'node:crypto';
import { z } from 'zod';

const numeric = z.string().regex(/^[1-9]\d{0,8}$/);
const imdb = z.string().regex(/^tt\d{7,10}$/);
const page = z
  .string()
  .regex(/^(?:[1-9]|[1-4]\d|50)$/)
  .transform(Number);
const base = z.object({ kind: z.enum(['movie', 'series']), page });
export const reviewQuery = z.discriminatedUnion('source', [
  base.extend({ source: z.literal('tmdb'), id: z.union([numeric, imdb]) }),
  base.extend({ source: z.literal('trakt'), id: z.union([numeric, imdb]) }),
  base.extend({
    source: z.literal('anilist'),
    id: z.string().regex(/^(?:mal:)?[1-9]\d{0,8}$/),
  }),
]);
export type ReviewQuery = z.infer<typeof reviewQuery>;
export type ReviewSource = ReviewQuery['source'];

const id = z.union([
  z.number().int().positive(),
  z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/),
]);
// Skip pathological individual rows without dropping valid reviews in the same page.
const body = z.string().max(65536);
const score = z.number().min(0).max(10).nullish();
const tmdb = z.object({
  id,
  author: z.string(),
  content: body,
  created_at: z.string(),
  author_details: z.object({ rating: score }).nullish(),
});
const animeQuery = `query Reviews($id: Int, $idMal: Int, $page: Int!) {
  Media(id: $id, idMal: $idMal, type: ANIME) {
    reviews(page: $page, perPage: 10, sort: RATING_DESC) {
      pageInfo { hasNextPage }
      nodes { id private score createdAt body(asHtml: false) user { name } }
    }
  }
}`;

// Keep the namespace in the page cache key. The same number can identify two
// different works. Send only the matching filter to AniList.
export function animeReviewRequest(id: string, page: number) {
  return {
    query: animeQuery,
    variables: id.startsWith('mal:')
      ? { idMal: Number(id.slice(4)), page }
      : { id: Number(id), page },
  };
}

const anilist = z.object({
  id,
  // This is an anonymous query. Ignore any explicitly unpublished review
  // before returning it or admitting a translation/cache write.
  private: z.literal(false).nullish(),
  user: z.object({ name: z.string() }).nullish(),
  body,
  createdAt: z.number(),
  score: z.number().min(0).max(100).nullish(),
});
const trakt = z.object({
  id,
  user: z.object({ username: z.string() }),
  comment: body,
  review: z.literal(true),
  spoiler: z.boolean(),
  created_at: z.string(),
  user_rating: score,
  user_stats: z.object({ rating: score }).nullish(),
});

function review(
  source: ReviewSource,
  id: string | number,
  author: string,
  raw: string,
  at: string | number,
  rating?: number | null,
  marked = false
) {
  const spoiler =
    marked || /\[spoiler\b|~!|>!|\|\||<spoiler\b|class=["']spoiler/i.test(raw);
  // Remote text is never rendered as HTML. Remove common formatting and image embeds.
  const text = raw
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/?[a-z][^>\n]{0,500}>/gi, '')
    .replace(/!?\[([^\]\n]{0,300})\]\(https?:\/\/[^)\n]{1,2048}\)/gi, '$1')
    .replace(/\[\/?spoiler\]|~!|!~|\*\*|__/gi, '')
    .trim();
  const timestamp = typeof at === 'number' ? at * 1000 : Date.parse(at);
  return {
    source,
    id: String(id),
    author: author.slice(0, 100),
    text,
    spoiler,
    timestamp: Number.isFinite(new Date(timestamp).getTime()) ? timestamp : 0,
    rating: rating ?? null,
    revision: createHash('sha256').update(text).digest('hex'),
  };
}

function rows<T>(
  schema: z.ZodType<T>,
  data: unknown[],
  convert: (row: T) => ReturnType<typeof review>
) {
  return data.flatMap((raw) => {
    const parsed = schema.safeParse(raw);
    if (!parsed.success) return [];
    const item = convert(parsed.data);
    return item.text ? [item] : [];
  });
}

// Match provider page sizes, not untrusted remote array lengths.
const list = z.array(z.unknown()).max(50);
export function parseReviews(q: ReviewQuery, raw: unknown, lastPage = 1) {
  let items: ReturnType<typeof review>[];
  let more = false;
  switch (q.source) {
    case 'tmdb': {
      const page = z
        .object({ results: list, total_pages: z.number().int().nonnegative() })
        .parse(raw);
      more = page.total_pages > q.page;
      items = rows(tmdb, page.results, (r) =>
        review(
          'tmdb',
          r.id,
          r.author,
          r.content,
          r.created_at,
          r.author_details?.rating
        )
      );
      break;
    }
    case 'anilist': {
      const response = z
        .object({
          // GraphQL can report an error inside a successful HTTP response.
          errors: z
            .array(
              z.object({
                status: z.number().optional(),
                path: z.array(z.union([z.string(), z.number()])).optional(),
              })
            )
            .optional(),
          data: z.object({
            Media: z
              .object({
                reviews: z.object({
                  nodes: list,
                  pageInfo: z.object({ hasNextPage: z.boolean() }),
                }),
              })
              .nullable(),
          }),
        })
        .parse(raw);
      if (response.errors?.length) {
        // Some GraphQL gateways preserve HTTP 200 for a missing title.
        // Partial data, auth failures and missing nested fields are not an
        // authoritative empty page and must never be cached as one.
        const missing =
          !response.data.Media &&
          response.errors.every(
            (error) =>
              error.status === 404 &&
              (!error.path ||
                (error.path.length === 1 && error.path[0] === 'Media'))
          );
        if (!missing) throw new Error('AniList review query failed');
      }
      if (!response.data.Media) return { items: [], more: false };
      const page = response.data.Media.reviews;
      more = page.pageInfo.hasNextPage;
      items = rows(anilist, page.nodes, (r) =>
        review(
          'anilist',
          r.id,
          r.user?.name ?? '',
          r.body,
          r.createdAt,
          r.score == null ? null : r.score / 10
        )
      );
      break;
    }
    case 'trakt':
      more = lastPage > q.page;
      items = rows(trakt, list.parse(raw), (r) =>
        review(
          'trakt',
          r.id,
          r.user.username,
          r.comment,
          r.created_at,
          r.user_rating ?? r.user_stats?.rating,
          r.spoiler
        )
      );
  }
  return { items, more: more && q.page < 50 };
}
