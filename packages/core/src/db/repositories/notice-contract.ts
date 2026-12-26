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

/** An actionable notice must be attached to the actual descriptor requested by the
 * player. Addon metadata keys/labels are hints, not proof of an alias. Keep the
 * numeric component as text (large IDs must not be rounded via Number). */
export function canonicalNoticeTarget(d: {
  k: string;
  i?: string;
  t?: string;
}): Omit<NoticeTarget, 'label'> | undefined {
  if (
    (d.k !== 'movie' && d.k !== 'series') ||
    !d.i ||
    (d.t !== d.k && d.t !== 'anime')
  )
    return;
  const m =
    /^(tt|imdb|tmdb|tvdb|kitsu|anilist|mal|anidb_id|anidbid|anidb|simkl|trakt)[:-]?([0-9]{1,18})$/.exec(
      d.i
    );
  if (!m) return;
  const prefix = m[1];
  const provider = (
    prefix === 'tt'
      ? 'imdb'
      : prefix === 'anidb_id' || prefix === 'anidbid'
        ? 'anidb'
        : prefix
  ) as NoticeProvider;
  const id = provider === 'imdb' ? 'tt' + m[2] : m[2];
  if (!isNoticeProviderId(provider, id)) return;
  return { kind: d.k, provider, id };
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
    notifyDevice: z.boolean().optional(),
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
    if (v.target && v.notifyDevice)
      ctx.addIssue({
        code: 'custom',
        path: ['notifyDevice'],
        message: 'Device notifications are only available for global notices',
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
