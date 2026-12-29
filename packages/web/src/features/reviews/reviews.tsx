import React from 'react';
import { t } from '@lingui/core/macro';
import { useQuery, useQueries } from '@tanstack/react-query';
import { BiChevronRight, BiCommentDetail, BiHide } from 'react-icons/bi';
import { Drawer } from '@aiostreams/ui/drawer';
import { Switch } from '@aiostreams/ui/switch';
import { Select } from '@aiostreams/ui/select';
import { ScrollRoot, useNear } from '@/hooks/use-in-view';
import { dateFormat } from '@/lib/format';
import { formatLocale } from '@/lib/i18n';
import { focusDialog, useDialogStart, useRestoreFocus } from '@/lib/input';
import { useKey } from '@/lib/jellyfin/queries';
import { useFeature } from '@/lib/jellyfin/server-info';
import { useSession } from '@/lib/jellyfin/session';
import type { BaseItemDto } from '@/lib/jellyfin/types';
import { settings, useSetting } from '@/lib/settings';
import {
  names,
  reviewTargets,
  reviewList,
  translationLanguage,
  type Page,
  type Review,
  type Target,
  type Source,
} from './model';

const path = '/Venaryo/Reviews';
const action =
  'min-h-11 rounded-md text-sm font-medium text-brand-400 hover:underline';
type RequestPage = Target & { page: number };

function Body({
  item,
  request,
  auto,
}: {
  item: Review;
  request: RequestPage;
  auto: boolean;
}) {
  const { client } = useSession();
  const [ref, near] = useNear<HTMLDivElement>('0px');
  const [expanded, expand] = React.useState(false);
  const [manual, setManual] = React.useState<boolean>();
  const preview = !expanded && item.text.length > 450;
  const translate = manual ?? auto;
  const language = translationLanguage(formatLocale());
  const translation = useQuery({
    queryKey: [
      ...useKey(),
      'review-translation',
      item.revision,
      language,
      preview,
    ],
    enabled: translate && (near || manual === true),
    staleTime: 3600000,
    retry: false,
    queryFn: () =>
      client.post<{ text: string }>(
        path + '/Translation',
        { language, revision: item.revision, preview },
        request
      ),
  });
  const translated = translate && translation.data?.text;
  const original = preview
    ? Array.from(item.text).slice(0, 450).join('')
    : item.text;
  return (
    <div ref={ref}>
      <p
        dir="auto"
        className="select-text whitespace-pre-line text-sm leading-relaxed [overflow-wrap:anywhere] sm:text-base"
      >
        {translated || original}
        {preview ? '…' : ''}
      </p>
      <div className="flex flex-wrap items-center gap-x-5">
        {translate && translation.isError && (
          <span
            role="status"
            className="text-xs text-[--muted]"
          >{t`Translation unavailable`}</span>
        )}
        {translate && translation.isError && (
          <button
            className={action}
            onClick={() => void translation.refetch()}
          >{t`Try again`}</button>
        )}
        <button className={action} onClick={() => setManual(!translate)}>
          {translate
            ? translation.isFetching
              ? t`Translating…`
              : t`Show original`
            : t`Translate`}
        </button>
        {item.text.length > 450 && (
          <button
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
}: {
  item: Review;
  request: RequestPage;
  auto: boolean;
}) {
  const [visible, reveal] = React.useState(!item.spoiler);
  return (
    <article className="min-w-0 space-y-3 py-5" data-ui="review">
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
        <Body key={String(auto)} item={item} request={request} auto={auto} />
      )}
    </article>
  );
}

function Feed({ targets }: { targets: Target[] }) {
  const { client } = useSession();
  const key = useKey();
  const [auto, setAuto] = useSetting(settings.interface.translateReviews);
  const [filter, setFilter] = React.useState('all');
  const [order, setOrder] = React.useState('featured');
  const [counts, setCounts] = React.useState<Partial<Record<Source, number>>>(
    {}
  );
  const box = React.useRef<HTMLDivElement>(null);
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
        client.get<Page>(path, request, signal),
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
  const loading = queries.some((q, i) => matches(i) && q.isPending);
  const failed = queries.some((q, i) => matches(i) && q.isError);
  const options = targets.filter(
    ({ source }) =>
      filter === source ||
      requests.some(
        (r, i) =>
          r.source === source &&
          (!queries[i]?.data ||
            queries[i]?.data?.more ||
            queries[i]?.data?.items.length)
      )
  );
  const reset = () => box.current?.scrollTo(0, 0);
  return (
    <>
      <div className="space-y-3 border-b border-white/10 pb-4">
        <div className="flex min-w-0 gap-2 max-[360px]:flex-col" data-nav-start>
          {(options.length > 1 || filter !== 'all') && (
            <div className="min-w-0 flex-1">
              <Select
                label={t`Source`}
                options={[
                  { value: 'all', label: t`All sources` },
                  ...options.map(({ source }) => ({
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
                { value: 'recent', label: t`Most recent` },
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
      <div
        ref={box}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-6 [@media(max-height:540px)]:flex-none [@media(max-height:540px)]:overflow-visible"
        data-ui="reviews-feed"
      >
        <ScrollRoot.Provider value={null}>
          <div className="divide-y divide-white/10">
            {entries.map(({ item, index }) => (
              <Entry
                key={item.source + ':' + item.id + ':' + item.revision}
                item={item}
                request={requests[index]!}
                auto={auto}
              />
            ))}
          </div>
        </ScrollRoot.Provider>
        {loading && (
          <p
            role="status"
            className="py-4 text-sm text-[--muted]"
          >{t`Loading reviews…`}</p>
        )}
        {!entries.length && !loading && !failed && (
          <p className="py-4 text-sm text-[--muted]">{t`No reviews found.`}</p>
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
                {t`${provider} is unavailable.`}
                <button
                  className={action}
                  disabled={q.isFetching}
                  onClick={() => void q.refetch()}
                >{t`Try again`}</button>
              </div>
            );
          if (!q.data?.more || page !== (counts[source] ?? 1)) return null;
          return (
            <button
              className={action + ' block'}
              key={source + page}
              onClick={() =>
                setCounts((old) => ({ ...old, [source]: page + 1 }))
              }
            >{t`More from ${provider}`}</button>
          );
        })}
      </div>
    </>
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
  const [open, setOpen] = React.useState(false);
  const restore = useRestoreFocus(open);
  if (!enabled || !supported) return null;
  const targets = reviewTargets(item, trakt, season);
  if (!targets.length) return null;
  return (
    <section data-ui="title-reviews">
      <button
        className="flex min-h-16 w-full max-w-3xl items-center gap-4 rounded-xl border border-white/10 bg-white/5 px-4 py-3 text-start hover:bg-white/10"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <BiCommentDetail className="shrink-0 text-2xl text-brand-400" />
        <span>
          <strong>{t`Reviews`}</strong>
          <span className="block text-xs text-[--muted]">{t`Reviews may contain spoilers.`}</span>
        </span>
        <BiChevronRight className="ms-auto shrink-0 text-xl rtl:rotate-180" />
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
        contentClass="flex flex-col overflow-hidden [@media(max-height:540px)]:overflow-y-auto px-4 sm:max-w-[32rem] sm:px-6"
      >
        {open && <Feed targets={targets} />}
      </Drawer>
    </section>
  );
}
