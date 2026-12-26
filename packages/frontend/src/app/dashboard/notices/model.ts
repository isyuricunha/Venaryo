export const NOTICE_LIMITS = { title: 120, body: 2000, label: 180 } as const;
export const PROVIDERS = {
  imdb: 'IMDb',
  tmdb: 'TMDB',
  anilist: 'AniList',
  kitsu: 'Kitsu',
  mal: 'MyAnimeList',
  tvdb: 'TVDB',
  anidb: 'AniDB',
  simkl: 'Simkl',
  trakt: 'Trakt',
} as const;

export interface NoticeTarget {
  kind: 'movie' | 'series';
  provider: keyof typeof PROVIDERS;
  id: string;
  label: string;
}
export type SearchHit = NoticeTarget & { year?: number };
export type Severity = 'info' | 'warning' | 'critical';

export interface NoticeInput {
  title: string;
  body: string;
  severity: Severity;
  banner: boolean;
  notifyDevice?: boolean;
  target: NoticeTarget | null;
  startsAt: number | null;
  expiresAt: number | null;
}
export interface AdminNotice extends NoticeInput {
  id: string;
  status: 'draft' | 'published' | 'withdrawn';
  createdAt: number;
  updatedAt: number;
  publishedAt: number | null;
}
export type FormState = Omit<NoticeInput, 'startsAt' | 'expiresAt'> & {
  scope: 'everyone' | 'title';
  start: string;
  end: string;
};

export const SEVERITY_LABELS: Record<Severity, string> = {
  info: 'Information',
  warning: 'Warning',
  critical: 'Critical',
};
export const kindLabel = (kind: NoticeTarget['kind']) =>
  kind === 'movie' ? 'Movie' : 'Series';
export const targetKey = (target: NoticeTarget) =>
  [target.kind, target.provider, target.id].join(':');

export function pickTarget({
  kind,
  provider,
  id,
  label,
}: SearchHit): NoticeTarget {
  return { kind, provider, id, label };
}
export function targetValid(target: NoticeTarget) {
  return (
    target.label.trim().length > 0 &&
    target.label.trim().length <= NOTICE_LIMITS.label &&
    (target.provider === 'imdb' ? /^tt\d{7,12}$/ : /^[1-9]\d{0,17}$/).test(
      target.id
    )
  );
}

export function visibility(notice: AdminNotice, now: number = Date.now()) {
  if (notice.status === 'draft') return 'Draft';
  if (notice.status === 'withdrawn') return 'Withdrawn';
  if (notice.expiresAt !== null && notice.expiresAt <= now) return 'Expired';
  if (notice.startsAt !== null && notice.startsAt > now) return 'Scheduled';
  return 'Live';
}

// datetime-local is a wall clock, not a UTC string. Display the browser's time
// zone alongside the inputs and convert only at the API boundary.
export function toLocalInput(value: number | null): string {
  if (value === null) return '';
  const d = new Date(value);
  const n = (v: number) => String(v).padStart(2, '0');
  return `${String(d.getFullYear()).padStart(4, '0')}-${n(d.getMonth() + 1)}-${n(d.getDate())}T${n(d.getHours())}:${n(d.getMinutes())}`;
}
function parseLocalInput(
  value: string,
  original: number | null
): number | null {
  if (!value) return null;
  // Preserve seconds, milliseconds and the exact side of a DST fold unless
  // the operator actually changed the displayed minute.
  if (original !== null && value === toLocalInput(original)) return original;
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) && toLocalInput(ms) === value ? ms : NaN;
}

export function initialForm(notice: AdminNotice | null): FormState {
  return {
    title: notice?.title ?? '',
    body: notice?.body ?? '',
    severity: notice?.severity ?? 'info',
    scope: notice?.target ? 'title' : 'everyone',
    target: notice?.target ?? null,
    notifyDevice: !notice?.target && !!notice?.notifyDevice,
    banner: !notice?.target && (notice?.banner ?? false),
    start: toLocalInput(notice?.startsAt ?? null),
    end: toLocalInput(notice?.expiresAt ?? null),
  };
}

export function noticeInput(
  state: FormState,
  original: AdminNotice | null
): { value: NoticeInput } | { error: string } {
  const title = state.title.trim(),
    body = state.body.trim();
  if (!title || title.length > NOTICE_LIMITS.title)
    return { error: 'Enter a headline of up to 120 characters.' };
  if (!body || body.length > NOTICE_LIMITS.body)
    return { error: 'Enter a message of up to 2,000 characters.' };
  if (state.scope === 'title' && (!state.target || !targetValid(state.target)))
    return {
      error: 'Choose one catalog title or specify its exact provider ID.',
    };
  const startsAt = parseLocalInput(state.start, original?.startsAt ?? null);
  const expiresAt = parseLocalInput(state.end, original?.expiresAt ?? null);
  if (Number.isNaN(startsAt) || Number.isNaN(expiresAt))
    return { error: 'Choose a valid date and time in your local time zone.' };
  if (startsAt !== null && expiresAt !== null && expiresAt <= startsAt)
    return { error: 'The end time must be after the start time.' };
  return {
    value: {
      title,
      body,
      severity: state.severity,
      target: state.scope === 'title' ? pickTarget(state.target!) : null,
      notifyDevice: state.scope === 'everyone' && !!state.notifyDevice,
      banner: state.scope === 'everyone' && state.banner,
      startsAt,
      expiresAt,
    },
  };
}
