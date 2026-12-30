import React from 'react';
import { t } from '@lingui/core/macro';
import {
  useQuery,
  useQueries,
  useQueryClient,
  type QueryStatus,
} from '@tanstack/react-query';
import { BiChevronRight, BiCommentDetail, BiHide } from 'react-icons/bi';
import { Drawer } from '@aiostreams/ui/drawer';
import { Switch } from '@aiostreams/ui/switch';
import { Select } from '@aiostreams/ui/select';
import { ScrollRoot, watch } from '@/hooks/use-in-view';
import { dateFormat } from '@/lib/format';
import { formatLocale } from '@/lib/i18n';
import { focusDialog, useDialogStart, useRestoreFocus } from '@/lib/input';
import { JellyfinError } from '@/lib/jellyfin/client';
import { useKey } from '@/lib/jellyfin/queries';
import { useFeature } from '@/lib/jellyfin/server-info';
import { useSession } from '@/lib/jellyfin/session';
import type { BaseItemDto } from '@/lib/jellyfin/types';
import { settings, useSetting } from '@/lib/settings';
import {
  names,
  reviewTargets,
  reviewList,
  reviewPageEnabled,
  translationLanguage,
  type Page,
  type Review,
  type Target,
  type Source,
} from './model';

import { makeTranslationQueue, reviewPreview } from './reading';

const path = '/Venaryo/Reviews';
const windowSize = 8;
// One bounded provider chunk can be translated once, even when only its
// preview is visible. Very long reviews still defer their unread tail.
const automaticFullLimit = 4000;
type Queue = ReturnType<typeof makeTranslationQueue>;
const action =
  'min-h-11 rounded-md px-1 text-sm font-medium text-brand-400 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 disabled:text-[--muted] aria-disabled:text-[--muted]';
type RequestPage = Target & { page: number };

/** An observer is shared by all visible reviews; a quick scroll should not submit text. */
function useReadingPosition(auto: boolean) {
  const ref = React.useRef<HTMLDivElement>(null);
  const root = React.useContext(ScrollRoot);
  const [reading, setReading] = React.useState(false);
  React.useEffect(() => {
    const el = ref.current;
    if (!auto || !el || !root) {
      setReading(false);
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = watch(el, root, '0px', ({ isIntersecting }) => {
      clearTimeout(timer);
      if (isIntersecting) timer = setTimeout(() => setReading(true), 350);
      else setReading(false);
    });
    return () => {
      clearTimeout(timer);
      stop();
    };
  }, [auto, root]);
  return [ref, reading] as const;
}

/** Never ask the service again before its retry window; this timer does not issue a request. */
function useRetryDelay(error: unknown, updatedAt: number) {
  const until =
    updatedAt +
    (error instanceof JellyfinError ? (error.retryAfterMs ?? 0) : 0);
  const [, update] = React.useReducer((n: number) => n + 1, 0);
  React.useEffect(() => {
    const ms = until - Date.now();
    if (ms > 0) {
      const timer = setTimeout(update, ms + 1);
      return () => clearTimeout(timer);
    }
  }, [until]);
  return Date.now() < until;
}

function Retry({
  error,
  updatedAt,
  busy,
  retry,
}: {
  error: unknown;
  updatedAt: number;
  busy: boolean;
  retry: () => void;
}) {
  const delayed = useRetryDelay(error, updatedAt);
  return (
    <button
      type="button"
      className={action}
      disabled={busy || delayed}
      onClick={retry}
    >{t`Try again`}</button>
  );
}

function Body({
  item,
  request,
  auto,
  queue,
}: {
  item: Review;
  request: RequestPage;
  auto: boolean;
  queue: Queue;
}) {
  const { client } = useSession();
  const scope = useKey();
  const queryClient = useQueryClient();
  const [expanded, expand] = React.useState(false);
  const [manual, setManual] = React.useState<boolean>();
  const [ref, reading] = useReadingPosition(auto && manual === undefined);
  const display = React.useMemo(() => reviewPreview(item.text), [item.text]);
  const preview = !expanded && display.clipped;
  const original = preview ? display.text : item.text;
  const language = translationLanguage(formatLocale());
  const desired = manual ?? auto;
  const requestNow = desired && (manual === true || reading);
  const { kind, source, id, page } = request;
  const baseKey = React.useMemo(
    () => [
      ...scope,
      'review-translation',
      kind,
      source,
      id,
      page,
      item.id,
      item.revision,
      language,
    ],
    [scope, kind, source, id, page, item.id, item.revision, language]
  );
  const fullKey = React.useMemo(() => [...baseKey, false], [baseKey]);
  const previewKey = React.useMemo(() => [...baseKey, true], [baseKey]);
  // If the short request is already running, let it finish on expansion.
  // The server can then reuse the prefix rather than restarting it.
  const previewBusy =
    queryClient.getQueryState(previewKey)?.fetchStatus === 'fetching';
  const serverPreview =
    (preview || previewBusy) &&
    item.text.length > automaticFullLimit &&
    !queryClient.getQueryData<{ text: string }>(fullKey);
  const queryKey = serverPreview ? previewKey : fullKey;
  const translation = useQuery<{ text: string }>({
    queryKey,
    enabled: (q) => requestNow && q.state.status !== 'error',
    retry: false,
    retryOnMount: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    // The server verifies this exact immutable review revision and language.
    // Opening or collapsing the same text never makes its translation stale.
    staleTime: Infinity,
    queryFn: ({ signal }) =>
      queue(signal, () =>
        client.request<{ text: string }>('POST', path + '/Translation', {
          query: request,
          body: { language, revision: item.revision, preview: serverPreview },
          signal,
          connectivity: false,
        })
      ),
  });
  // The query observer stays mounted to display a cached translation; disabling
  // an observer alone does not abort work already queued or in flight.
  React.useEffect(() => {
    if (!requestNow) void queryClient.cancelQueries({ queryKey, exact: true });
  }, [requestNow, queryClient, queryKey]);
  const translated =
    desired && (preview || !serverPreview) && translation.data?.text;
  const translatedPreview =
    translated && preview && !serverPreview
      ? reviewPreview(translated)
      : undefined;
  const shown = translatedPreview
    ? translatedPreview.text
    : translated || original;
  const clipped = translatedPreview ? translatedPreview.clipped : preview;
  const busy = desired && translation.isFetching;
  const failed = desired && translation.isError && !translated;
  const delayed = useRetryDelay(translation.error, translation.errorUpdatedAt);
  const control = React.useId();
  return (
    <div ref={ref}>
      <p
        id={control}
        dir="auto"
        lang={translated ? language : undefined}
        className="select-text whitespace-pre-line text-sm leading-relaxed [overflow-wrap:anywhere] sm:text-base"
      >
        {shown}
        {clipped ? '…' : ''}
      </p>
      <div className="mt-1 flex flex-wrap items-center gap-x-4 text-xs text-[--muted]">
        <span role="status">
          {failed
            ? t`Translation unavailable. Showing the original.`
            : busy
              ? t`Translating…`
              : translated
                ? shown === original
                  ? t`Translation matches the original.`
                  : t`Machine translation`
                : null}
        </span>
        <button
          type="button"
          className={action}
          aria-controls={control}
          aria-disabled={(failed && delayed) || undefined}
          onClick={() => {
            if (failed) {
              if (!delayed) void translation.refetch();
            } else setManual(!(busy || translated));
          }}
        >
          {failed
            ? t`Try again`
            : busy
              ? t`Cancel translation`
              : translated
                ? t`Show original`
                : t`Translate`}
        </button>
        {display.clipped && (
          <button
            type="button"
            aria-controls={control}
            aria-expanded={expanded}
            className={action}
            onClick={() => expand(!expanded)}
          >
            {expanded ? t`Read less` : t`Read more`}
          </button>
        )}
      </div>
    </div>
  );
}

function Entry({
  item,
  request,
  auto,
  queue,
}: {
  item: Review;
  request: RequestPage;
  auto: boolean;
  queue: Queue;
}) {
  const [revealed, reveal] = React.useState(false);
  const visible = !item.spoiler || revealed;
  return (
    <article
      tabIndex={-1}
      className="min-w-0 space-y-3 py-5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px]"
      data-ui="review"
    >
      <div className="flex items-center gap-3">
        <span
          aria-hidden
          className="grid size-9 shrink-0 place-items-center rounded-full bg-brand-400/15 font-semibold text-brand-400"
        >
          {Array.from(item.author)[0]?.toUpperCase() || '?'}
        </span>
        <div className="min-w-0 flex-1">
          <strong dir="auto" className="block truncate text-sm">
            {item.author || t`Anonymous`}
          </strong>
          <div className="text-xs text-[--muted]">
            {names[item.source]}
            {item.timestamp > 0 &&
              ' · ' +
                dateFormat({ dateStyle: 'medium' }).format(item.timestamp)}
          </div>
        </div>
        {item.rating != null && (
          <span className="shrink-0 text-sm">
            ★ {item.rating.toLocaleString(formatLocale())}/10
          </span>
        )}
      </div>
      {item.spoiler && (
        <button
          className="flex min-h-11 w-full items-center gap-2 rounded-lg border border-dashed border-white/20 px-3 text-sm"
          aria-expanded={visible}
          onClick={() => reveal(!visible)}
        >
          <BiHide aria-hidden />
          {t`Contains spoilers`}
          <span className="ms-auto text-brand-400">
            {visible ? t`Hide` : t`Reveal`}
          </span>
        </button>
      )}
      {visible && (
        <Body item={item} request={request} auto={auto} queue={queue} />
      )}
    </article>
  );
}

function Feed({ targets }: { targets: Target[] }) {
  const { client } = useSession();
  const key = useKey();
  const [auto, setAuto] = useSetting(settings.interface.translateReviews);
  const [queue] = React.useState(makeTranslationQueue);
  const [limit, setLimit] = React.useState(windowSize);
  const focusNext = React.useRef<number | null>(null);
  const [viewport, setViewport] = React.useState<HTMLDivElement | null>(null);
  const [filter, setFilter] = React.useState('all');
  const [order, setOrder] = React.useState('featured');
  const [counts, setCounts] = React.useState<Partial<Record<Source, number>>>(
    {}
  );
  const box = React.useRef<HTMLDivElement>(null);
  const setBox = React.useCallback((el: HTMLDivElement | null) => {
    box.current = el;
    setViewport(el);
  }, []);
  useDialogStart(box, true);
  const requests = targets.flatMap((target) =>
    Array.from({ length: counts[target.source] ?? 1 }, (_, i) => ({
      ...target,
      page: i + 1,
    }))
  );
  const queries = useQueries({
    queries: requests.map((request) => ({
      queryKey: [...key, 'reviews', request],
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        client.request<Page>('GET', path, {
          query: request,
          signal,
          connectivity: false,
        }),
      enabled: (q: { state: { status: QueryStatus } }) =>
        reviewPageEnabled(filter, request.source, q.state.status),
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
      retryOnMount: false,
      staleTime: 15 * 60 * 1000,
      retry: false,
    })),
  });
  const matches = (i: number) =>
    filter === 'all' || requests[i]?.source === filter;
  const entries = reviewList(
    queries.map((q, i) => (matches(i) ? q.data : undefined)),
    order === 'recent'
  );
  // In featured order a new page belongs below all pages already read.
  if (order === 'featured')
    entries.sort((a, b) => requests[a.index]!.page - requests[b.index]!.page);
  React.useLayoutEffect(() => {
    const n = focusNext.current;
    if (!viewport || n === null) return;
    const added = viewport.querySelectorAll<HTMLElement>(
      'article[data-ui="review"]'
    )[n];
    if (added) {
      focusNext.current = null;
      added.focus({ preventScroll: true });
      added.scrollIntoView({ block: 'nearest' });
    }
  }, [limit, entries.length, viewport]);
  const loading = queries.some((q, i) => matches(i) && q.isPending);
  const failed = queries.some((q, i) => matches(i) && q.isError);
  const reset = () => {
    focusNext.current = null;
    setLimit(windowSize);
    viewport?.scrollTo(0, 0);
  };
  return (
    <div
      ref={setBox}
      className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-6 pe-1"
      data-ui="reviews-feed"
    >
      <div className="space-y-3 border-b border-white/10 px-2 pb-4">
        <div className="flex min-w-0 gap-2 max-[360px]:flex-col" data-nav-start>
          {(targets.length > 1 || filter !== 'all') && (
            <div className="min-w-0 flex-1">
              <Select
                label={t`Source`}
                options={[
                  { value: 'all', label: t`All sources` },
                  ...targets.map(({ source }) => ({
                    value: source,
                    label: names[source],
                  })),
                ]}
                value={filter}
                onValueChange={(v) => {
                  setFilter(v);
                  reset();
                }}
              />
            </div>
          )}
          <div className="min-w-0 flex-1">
            <Select
              label={t`Sort by`}
              options={[
                { value: 'featured', label: t`Featured` },
                { value: 'recent', label: t`Newest loaded` },
              ]}
              value={order}
              onValueChange={(v) => {
                setOrder(v);
                reset();
              }}
            />
          </div>
        </div>
        <Switch
          side="right"
          label={t`Translate reviews automatically`}
          help={t`Translation sends public review text to Google Translate.`}
          value={auto}
          onValueChange={setAuto}
        />
      </div>
      <div>
        <ScrollRoot.Provider value={viewport}>
          <div className="divide-y divide-white/10">
            {entries.slice(0, limit).map(({ item, index }) => (
              <Entry
                key={[item.source, item.id, item.revision, item.spoiler].join(
                  ':'
                )}
                item={item}
                request={requests[index]!}
                auto={auto}
                queue={queue}
              />
            ))}
          </div>
        </ScrollRoot.Provider>
        {loading && entries.length === 0 && (
          <div
            aria-hidden="true"
            className="space-y-3 py-4 motion-safe:animate-pulse"
          >
            <div className="h-3 w-28 rounded bg-white/15" />
            <div className="h-3 w-5/6 rounded bg-white/10" />
          </div>
        )}
        {loading && (
          <p
            role="status"
            className="py-4 text-sm text-[--muted]"
          >{t`Loading reviews…`}</p>
        )}
        {!entries.length && !loading && !failed && (
          <p className="py-4 text-sm text-[--muted]">{t`No reviews found.`}</p>
        )}
        {entries.length > limit && (
          <button
            type="button"
            className={action}
            onClick={() => {
              focusNext.current = limit;
              setLimit((n) => n + windowSize);
            }}
          >
            {t`Show more reviews`}
          </button>
        )}
        {queries.map((q, i) => {
          const { source, page } = requests[i]!;
          if (!matches(i)) return null;
          const provider = names[source];
          if (q.isError)
            return (
              <div
                className="flex flex-wrap items-center justify-between gap-2 text-sm"
                key={source + page}
              >
                <span role="status">{t`${provider} is unavailable.`}</span>
                <Retry
                  error={q.error}
                  updatedAt={q.errorUpdatedAt}
                  busy={q.isFetching}
                  retry={() => void q.refetch()}
                />
              </div>
            );
          if (
            entries.length > limit ||
            !q.data?.more ||
            page !== (counts[source] ?? 1) ||
            page >= 50
          )
            return null;
          return (
            <button
              className={action + ' block'}
              key={source + page}
              onClick={() => {
                focusNext.current = entries.length;
                setLimit((n) => n + windowSize);
                setCounts((old) => ({ ...old, [source]: page + 1 }));
              }}
            >{t`More from ${provider}`}</button>
          );
        })}
      </div>
    </div>
  );
}

export function Reviews({
  item,
  season,
}: {
  item: BaseItemDto;
  season?: BaseItemDto;
}) {
  const [enabled] = useSetting(settings.interface.reviews);
  const supported = useFeature('reviews');
  const trakt = useFeature('traktReviews');
  const scope = useKey();
  if (!enabled || !supported) return null;
  const targets = reviewTargets(item, trakt, season);
  if (!targets.length) return null;
  // Closing the previous person's drawer is part of switching profiles.
  return (
    <Launcher
      key={JSON.stringify([...scope, item.Id])}
      item={item}
      targets={targets}
    />
  );
}

function Launcher({ item, targets }: { item: BaseItemDto; targets: Target[] }) {
  const [open, setOpen] = React.useState(false);
  const restore = useRestoreFocus(open);
  return (
    <section data-ui="title-reviews">
      <button
        className="flex min-h-16 w-full max-w-3xl items-center gap-4 rounded-xl border border-white/10 bg-white/5 px-4 py-3 text-start hover:bg-white/10"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <BiCommentDetail
          aria-hidden
          className="shrink-0 text-2xl text-brand-400"
        />
        <span>
          <strong>{t`Reviews`}</strong>
          <span className="block text-xs text-[--muted]">{t`Reviews may contain spoilers.`}</span>
        </span>
        <BiChevronRight
          aria-hidden
          className="ms-auto shrink-0 text-xl rtl:rotate-180"
        />
      </button>
      <Drawer
        data-ui="dialog"
        data-name="reviews"
        open={open}
        onOpenChange={setOpen}
        onOpenAutoFocus={focusDialog}
        onCloseAutoFocus={restore}
        title={t`Reviews`}
        description={item.Name ?? ''}
        side="right"
        titleClass="pe-10"
        headerClass="shrink-0 text-start [overflow-wrap:anywhere] [&_p]:line-clamp-2"
        contentClass="flex flex-col overflow-hidden px-4 sm:max-w-[32rem] sm:px-6"
      >
        {open && (
          <Feed
            key={targets
              .map((target) => target.source + ':' + target.id)
              .join('|')}
            targets={targets}
          />
        )}
      </Drawer>
    </section>
  );
}
