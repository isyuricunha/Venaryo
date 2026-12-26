import { z } from 'zod';
import {
  noticeProviders,
  isNoticeProviderId,
  type NoticeQueryTarget,
  type NoticeProvider,
} from '@aiostreams/core';

const integerString = z
  .string()
  .regex(/^(?:0|[1-9][0-9]{0,8})$/)
  .transform(Number);
const paging = {
  limit: integerString
    .pipe(z.number().int().min(1).max(50))
    .optional()
    .default(20),
  offset: integerString
    .pipe(z.number().int().min(0).max(1000000))
    .optional()
    .default(0),
};
export const noticePage = z.strictObject(paging);
export const noticeTitleQuery = z
  .strictObject({
    ...paging,
    kind: z.enum(['movie', 'series']),
    ...Object.fromEntries(
      noticeProviders.map((p) => [
        p,
        z
          .string()
          .max(20)
          .refine((s) => isNoticeProviderId(p, s))
          .optional(),
      ])
    ),
  })
  .transform((q, ctx) => {
    const identities: Array<[NoticeProvider, string]> = [];
    for (const p of noticeProviders) {
      const v = (q as Record<string, unknown>)[p];
      if (typeof v === 'string') identities.push([p, v]);
    }
    if (identities.length !== 1) {
      ctx.addIssue({
        code: 'custom',
        message: 'Exactly one canonical provider ID is required',
      });
      return z.NEVER;
    }
    const [provider, id] = identities[0];
    return {
      target: { kind: q.kind, provider, id } satisfies NoticeQueryTarget,
      page: { limit: q.limit, offset: q.offset },
    };
  });
