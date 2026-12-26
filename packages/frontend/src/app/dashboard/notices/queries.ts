import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import type { AdminNotice, NoticeInput, SearchHit } from './model';

export const noticesKey = ['dashboard', 'notices'] as const;
export const PAGE_SIZE = 12;
export function useNotices(offset: number) {
  return useQuery({
    queryKey: [...noticesKey, offset],
    queryFn: ({ signal }) =>
      api<{ items: AdminNotice[]; total: number }>(
        `/dashboard/notices?limit=${PAGE_SIZE}&offset=${offset}`,
        { signal }
      ),
    refetchOnWindowFocus: 'always',
  });
}
export function useTargets(q: string, enabled: boolean) {
  return useQuery({
    queryKey: ['dashboard', 'notice-targets', q],
    queryFn: ({ signal }) =>
      api<{ items: SearchHit[] }>(
        `/dashboard/notices/targets?q=${encodeURIComponent(q)}`,
        { signal }
      ),
    enabled: enabled && q.length >= 2,
  });
}
export function saveNotice(original: AdminNotice | null, value: NoticeInput) {
  return original
    ? api<{ notice: AdminNotice }>(
        `PUT /dashboard/notices/${encodeURIComponent(original.id)}`,
        { body: { ...value, expectedUpdatedAt: original.updatedAt } }
      )
    : api<{ notice: AdminNotice }>('POST /dashboard/notices', {
        body: { ...value },
      });
}
export type NoticeAction = 'publish' | 'withdraw' | 'delete';

// Bind every consequential action to the exact revision the operator reviewed.
// In particular, never look up a newer revision when the dialog is confirmed.
export function changeNoticeStatus(
  original: AdminNotice,
  action: NoticeAction
) {
  const path = `/dashboard/notices/${encodeURIComponent(original.id)}` as const;
  const options = { body: { expectedUpdatedAt: original.updatedAt } };
  return action === 'delete'
    ? api<{ deleted: boolean }>(`DELETE ${path}`, options)
    : api<{ notice: AdminNotice }>(`POST ${path}/${action}`, options);
}
