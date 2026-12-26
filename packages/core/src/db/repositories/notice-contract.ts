import { z } from 'zod';

export const noticeProviders = [
  'imdb',
  'tmdb',
  'tvdb',
  'kitsu',
  'anilist',
  'mal',
  'anidb',
  'simkl',
  'trakt',
] as const;
export type NoticeProvider = (typeof noticeProviders)[number];
export type NoticeKind = 'movie' | 'series';

export function isNoticeProviderId(
  provider: NoticeProvider,
  id: string
): boolean {
  return (provider === 'imdb' ? /^tt[0-9]{7,12}$/ : /^[1-9][0-9]{0,17}$/).test(
    id
  );
}

// Control characters and directional overrides do not belong in an
// announcement; keep ordinary Unicode and allow line breaks in the body.
const controls = /[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u;
const plain = (max: number, multiline = false) =>
  z
    .string()
    .transform((s) => s.replace(/\r\n?/g, '\n').trim())
    .pipe(
      z
        .string()
        .min(1)
        .max(max)
        .refine(
          (s) => !controls.test(s) && (multiline || !/[\t\n]/.test(s)),
          'Invalid control character'
        )
    );

export const noticeTargetSchema = z
  .strictObject({
    kind: z.enum(['movie', 'series']),
    provider: z.enum(noticeProviders),
    id: z.string().max(20),
    label: plain(180),
  })
  .refine((v) => isNoticeProviderId(v.provider, v.id), {
    message: 'Invalid provider ID',
    path: ['id'],
  });

const instant = z.number().int().min(0).max(8_640_000_000_000_000).nullable();
export const noticeInputSchema = z
  .strictObject({
    title: plain(120),
    body: plain(2000, true),
    severity: z.enum(['info', 'warning', 'critical']),
    banner: z.boolean(),
    target: noticeTargetSchema.nullable(),
    startsAt: instant,
    expiresAt: instant,
  })
  .superRefine((v, ctx) => {
    if (
      v.startsAt !== null &&
      v.expiresAt !== null &&
      v.expiresAt <= v.startsAt
    )
      ctx.addIssue({
        code: 'custom',
        path: ['expiresAt'],
        message: 'End must be after start',
      });
    if (v.target && v.banner)
      ctx.addIssue({
        code: 'custom',
        path: ['banner'],
        message: 'A title notice cannot be a global banner',
      });
  });
export type NoticeInput = z.infer<typeof noticeInputSchema>;
export type NoticeTarget = z.infer<typeof noticeTargetSchema>;
export type NoticeStatus = 'draft' | 'published' | 'withdrawn';
export interface AdminNotice extends NoticeInput {
  id: string;
  revision: number;
  status: NoticeStatus;
  createdAt: number;
  updatedAt: number;
  publishedAt: number | null;
}
export interface ViewerNotice extends NoticeInput {
  id: string;
  revision: number;
  publishedAt: number;
  read: boolean;
}
