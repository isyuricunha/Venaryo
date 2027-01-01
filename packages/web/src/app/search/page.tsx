import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import React from 'react';
import {
  LuArrowUpLeft,
  LuChevronDown,
  LuLoaderCircle,
  LuSearch,
  LuSearchX,
} from 'react-icons/lu';
import { toast } from 'sonner';
import {
  BiCog,
  BiHistory,
  BiMicrophone,
  BiPlayCircle,
  BiX,
} from 'react-icons/bi';
import { Button, IconButton } from '@aiostreams/ui/button';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from '@aiostreams/ui/context-menu';
import { Skeleton } from '@aiostreams/ui/skeleton';
import { cn } from '@aiostreams/ui/core/styling';
import { useDebounce } from '@aiostreams/ui/hooks/debounce';
import { currentHost, type Hearing } from '@/lib/hosts';
import { useAction, usingKeys } from '@/lib/input';
import { useSession } from '@/lib/jellyfin/session';
import { useServerInfo } from '@/lib/jellyfin/server-info';
import { useSearch, useSearchSuggestions } from '@/lib/jellyfin/queries';
import { useLiveTvShown } from '@/features/live-tv/live-tv';
import { settings, useSetting } from '@/lib/settings';
import { linkProblem, parseLink, type PlayLink } from '@/lib/playback/links';
import { useSearchHistory } from './search-history';
import { navigate, to } from '@/lib/paths';
import { PageBody } from '@/components/shell/page';
import { SearchResults } from './search-results';
import './search.css';

const SUGGESTIONS = 5;

export function SearchPage({ initialTerm }: { initialTerm: string }) {
  const { user } = useSession();
  const input = React.useRef<HTMLInputElement>(null);
  const [term, setTerm] = React.useState(initialTerm);
  // A term picked rather than typed, which searches at once and suggests nothing.
  const [chosen, setChosen] = React.useState('');
  const [expanded, setExpanded] = React.useState(false);
  // A new term resets filters/results, not the reading mode on this page.
  const [list, setList] = React.useState(false);
  const typed = term.trim();
  const debounced = useDebounce(typed, 250);
  // A link plays rather than searches, and isn't kept as a recent search.
  const link = React.useMemo(() => parseLink(typed), [typed]);
  const settled = typed === chosen || typed === debounced;
  const query = link || !settled ? '' : typed;
  const [combine] = useSetting(settings.interface.combineSearch);
  // One search per kind, so neither fills the other's result limit.
  const mixed = useSearch(query, 'Movie,Series', combine);
  const movies = useSearch(query, 'Movie', !combine);
  const shows = useSearch(query, 'Series', !combine);
  const people = useSearch(query, 'Person');
  const live = useLiveTvShown();
  const channels = useSearch(query, 'TvChannel', live);
  // A server's own library also finds these, where catalogs list none.
  const { stock } = useServerInfo();
  const collections = useSearch(query, 'BoxSet', stock);
  const episodes = useSearch(query, 'Episode', stock);
  const suggesting = typed !== chosen && !link;
  const hintTerm = useDebounce(typed, 200);
  const suggestions = useSearchSuggestions(
    hintTerm,
    SUGGESTIONS,
    suggesting && hintTerm === typed
  );
  const history = useSearchHistory(user.Id!);
  const choose = (picked: string) => {
    const next = picked.trim();
    setTerm(next);
    setChosen(next);
    setExpanded(false);
    history.add(next);
    if (usingKeys() && !currentHost().tv) input.current?.focus();
  };
  const voice = useVoice(choose, setTerm);
  // A remote reaches the microphone in one press, and the keyboard only on Select.
  const voiceFirst = !!voice && !!currentHost().tv;

  // Keeps the term in the address, so back returns to the same results.
  React.useEffect(() => {
    if ((settled || link) && query !== initialTerm) {
      navigate(to.search(query), { replace: true });
    }
  }, [query, initialTerm, settled, link]);

  const hints =
    suggesting &&
    typed.length >= 2 &&
    hintTerm === typed &&
    !suggestions.isError &&
    !suggestions.isPlaceholderData
      ? (suggestions.data?.SearchHints ?? []).filter((h) => h.Name?.trim())
      : [];
  useKeyboardCompletions(hints.map((h) => h.Name ?? '').filter(Boolean));
  const searching = query.length >= 2;

  const active = [
    ...(combine ? [mixed] : [movies, shows]),
    people,
    ...(stock ? [collections, episodes] : []),
    ...(live ? [channels] : []),
  ];
  const updating = active.some((r) => r.isFetching || r.isPlaceholderData);
  const busy = !link && typed.length >= 2 && (!settled || updating);
  const failed = active.filter((r) => r.isError);
  const items = (r: ReturnType<typeof useSearch>) =>
    r.isPlaceholderData ? [] : (r.data?.Items ?? []);
  const clear = () => {
    setTerm('');
    setChosen('');
    setExpanded(false);
    input.current?.focus();
  };
  return (
    <PageBody>
      <div
        data-ui="search-header"
        className="mx-auto max-w-[42rem] 2xl:max-w-[49rem]"
      >
        <h1 data-ui="page-title" className="sr-only">
          <Trans>Search</Trans>
        </h1>
        <div role="search" className="flex items-center gap-3">
          {voiceFirst && voice.button}
          <div
            data-ui="search-field"
            className="flex min-w-0 flex-1 items-center gap-2.5 rounded-2xl border pe-1.5 ps-4 sm:gap-3.5 sm:ps-5"
          >
            <LuSearch
              aria-hidden
              className="size-5 flex-none text-brand-400 sm:size-6"
            />
            <input
              ref={input}
              data-ui="search-input"
              aria-label={t`Search`}
              className="h-12 min-w-0 flex-1 appearance-none border-none bg-transparent p-0 text-base font-medium outline-none placeholder:text-sm placeholder:font-normal placeholder:text-white/60 sm:h-14 sm:text-xl sm:placeholder:text-base"
              autoFocus={!voiceFirst}
              type="search"
              autoComplete="off"
              enterKeyHint="search"
              value={term}
              onChange={(e) => {
                setTerm(e.target.value);
                setExpanded(false);
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (e.key === 'Escape' && term && !voice?.hearing) {
                  e.preventDefault();
                  clear();
                }
                if (e.key !== 'Enter') return;
                if (!link) {
                  choose(term);
                  if (
                    !currentHost().tv &&
                    matchMedia('(pointer: coarse)').matches
                  )
                    e.currentTarget.blur();
                } else if (!linkProblem(link)) navigate(to.link(typed));
              }}
              placeholder={
                voice?.hearing
                  ? t`Listening…`
                  : t`Movies, shows, people or a link`
              }
            />
            <span role="status" className="flex-none">
              {busy && (
                <>
                  <LuLoaderCircle
                    aria-hidden
                    className="size-4 text-brand-400 motion-safe:animate-spin"
                  />
                  <span className="sr-only">
                    <Trans>Searching</Trans>
                  </span>
                </>
              )}
            </span>
            {term && (
              <button
                type="button"
                data-ui="search-clear"
                aria-label={t`Clear`}
                className="group grid size-11 flex-none place-items-center rounded-full"
                onClick={clear}
              >
                <BiX className="size-7 rounded-full bg-white/10 p-1 text-white/85 transition-colors group-hover:bg-white/20" />
              </button>
            )}
          </div>
          {!voiceFirst && voice?.button}
        </div>
        {link && <LinkRow link={link} text={typed} />}
        {hints.length > 0 && (
          <div className="mt-3 flex items-start justify-center gap-2">
            <ul
              data-ui="search-suggestions"
              data-expanded={expanded || undefined}
              className="flex min-w-0 flex-1 flex-wrap justify-center gap-2"
            >
              {(expanded ? hints : hints.slice(0, 2)).map((hint, i) => (
                <li
                  key={hint.Id ?? i}
                  data-ui="search-suggestion"
                  className="flex min-w-0 flex-none"
                >
                  <button
                    type="button"
                    onClick={() => choose(hint.Name!)}
                    title={hint.Name!}
                    className="group flex w-full items-center justify-center gap-1.5 rounded-xl border border-white/10 bg-white/[0.04] px-3 py-1.5 text-start text-xs font-medium text-white/80 transition-colors hover:border-white/20 hover:bg-white/10 hover:text-white sm:rounded-full"
                  >
                    <LuArrowUpLeft
                      aria-hidden
                      className="size-3.5 flex-none text-white/60 transition group-hover:text-brand-400 motion-safe:group-hover:-translate-y-0.5 rtl:-scale-x-100"
                    />
                    <span
                      className={cn(
                        'min-w-0 break-words',
                        !expanded && 'line-clamp-2 sm:line-clamp-1'
                      )}
                    >
                      {hint.Name}
                    </span>
                    {hint.ProductionYear && (
                      <span className="hidden text-white/60 sm:inline">
                        {hint.ProductionYear}
                      </span>
                    )}
                  </button>
                </li>
              ))}
            </ul>
            {hints.length > 2 && (
              <button
                type="button"
                data-ui="search-suggestions-more"
                aria-label={t`More`}
                aria-expanded={expanded}
                onClick={() => setExpanded(!expanded)}
                className="grid size-11 flex-none place-items-center rounded-full border border-white/10 bg-white/5 text-white/75 transition-colors hover:bg-white/10 sm:size-8"
              >
                <LuChevronDown
                  className={cn(
                    'motion-safe:transition-transform',
                    expanded && 'rotate-180'
                  )}
                />
              </button>
            )}
          </div>
        )}
        {!typed && history.terms.length > 0 && (
          <section data-ui="search-history" className="mt-8 space-y-2">
            <div className="flex items-center justify-between gap-3">
              <h2 data-ui="section-title" className="font-semibold">
                <Trans>Recent searches</Trans>
              </h2>
              <Button size="sm" intent="gray-link" onClick={history.clear}>
                <Trans>Clear all</Trans>
              </Button>
            </div>
            <ul className="-mx-2">
              {history.terms.map((term) => (
                <li
                  key={term}
                  data-ui="search-history-item"
                  className="flex items-center rounded-lg border-b border-white/10 py-1 transition-colors hover:bg-white/[0.04]"
                >
                  {/* A TV, with no remove button, holds Select for it. */}
                  <ContextMenu>
                    <ContextMenuTrigger asChild>
                      <TermButton
                        icon={<BiHistory />}
                        label={term}
                        onClick={() => choose(term)}
                      />
                    </ContextMenuTrigger>
                    <ContextMenuContent data-ui="search-history-menu">
                      <ContextMenuItem onClick={() => history.remove(term)}>
                        <BiX />
                        <Trans>Remove</Trans>
                      </ContextMenuItem>
                    </ContextMenuContent>
                  </ContextMenu>
                  {!currentHost().tv && (
                    <IconButton
                      size="sm"
                      intent="gray-basic"
                      className="me-1 flex-none rounded-full"
                      icon={<BiX className="text-lg" />}
                      aria-label={t`Remove ${term}`}
                      onClick={() => history.remove(term)}
                    />
                  )}
                </li>
              ))}
            </ul>
          </section>
        )}

        {!typed && !history.terms.length && (
          <p className="mt-10 text-center text-lg font-medium text-white/75">
            <Trans>Find something to watch</Trans>
          </p>
        )}
      </div>
      {searching && (
        <div
          key={query}
          aria-busy={updating}
          data-ui="search-results"
          className="!mt-4"
          onClickCapture={(e) => {
            if ((e.target as HTMLElement).closest('a')) history.add(query);
          }}
        >
          <SearchResults
            query={query}
            combine={combine}
            titles={
              combine ? items(mixed) : [...items(movies), ...items(shows)]
            }
            people={items(people)}
            collections={stock ? items(collections) : []}
            episodes={stock ? items(episodes) : []}
            channels={live ? items(channels) : []}
            updating={updating}
            list={list}
            onLayoutChange={setList}
            onPick={() => history.add(query)}
            empty={
              updating ? (
                <div className="grid grid-cols-2 gap-4 sm:grid-cols-4 lg:grid-cols-6 2xl:grid-cols-8">
                  {Array.from({ length: 8 }, (_, i) => (
                    <Skeleton
                      key={i}
                      className="aspect-[2/3] h-auto w-full rounded-xl motion-reduce:animate-none"
                    />
                  ))}
                </div>
              ) : failed.length ? null : (
                <div
                  role="status"
                  className="flex flex-col items-center gap-3 py-10 text-center"
                >
                  <LuSearchX aria-hidden className="size-8 text-brand-400" />
                  <h2 className="max-w-full break-words text-xl font-semibold">
                    <Trans>Nothing found for “{query}”.</Trans>
                  </h2>
                  <p className="text-sm text-white/65">
                    <Trans>Try another title or check the spelling.</Trans>
                  </p>
                  <Button
                    intent="gray-subtle"
                    className="mt-2 rounded-full"
                    onClick={clear}
                  >
                    <Trans>Search again</Trans>
                  </Button>
                </div>
              )
            }
          />
          {!updating && failed.length > 0 && (
            <div
              role="alert"
              className="mt-6 flex flex-wrap items-center justify-center gap-4 text-white/80"
            >
              <Trans>Could not load this catalog</Trans>
              <Button
                intent="gray-subtle"
                size="sm"
                className="rounded-full"
                onClick={() => failed.forEach((r) => void r.refetch())}
              >
                <Trans>Retry</Trans>
              </Button>
            </div>
          )}
        </div>
      )}
    </PageBody>
  );
}

/** Plays the link, or says why this device can't, opening the settings where one would let it. */
function LinkRow({ link, text }: { link: PlayLink; text: string }) {
  const problem = linkProblem(link);
  const fix = problem?.inSettings;
  const Icon = fix ? BiCog : BiPlayCircle;
  return (
    <div data-ui="search-link" className="mt-4 flex">
      <button
        type="button"
        data-focus="own"
        disabled={!!problem && !fix}
        className="flex min-w-0 flex-1 items-center gap-3 rounded-lg px-2 py-2 text-start transition-colors focus-visible:bg-white/10 enabled:hover:bg-white/[0.04] disabled:opacity-60 [[data-tv]_&]:py-3"
        onClick={() => navigate(fix ? to.settings('player') : to.link(text))}
      >
        <Icon className="flex-none text-2xl text-[--muted]" />
        <span className="min-w-0 flex-1">
          <span className="block truncate">
            {link.kind === 'file' ? (
              <Trans>Play file</Trans>
            ) : (
              <Trans>Play link</Trans>
            )}
          </span>
          <span
            className={cn(
              'block text-sm text-[--muted]',
              !problem && 'truncate'
            )}
          >
            {problem?.reason ?? link.name}
          </span>
        </span>
      </button>
    </div>
  );
}

/** Offers the suggestions on the on-screen keyboard too, where a remote can reach them while typing. */
function useKeyboardCompletions(names: string[]) {
  const show = currentHost().keyboardCompletions;
  const key = names.join('\n');
  React.useEffect(() => {
    show?.(key ? key.split('\n') : []);
  }, [show, key]);
  React.useEffect(() => () => show?.([]), [show]);
}

const TermButton = React.forwardRef<
  HTMLButtonElement,
  React.ButtonHTMLAttributes<HTMLButtonElement> & {
    icon: React.ReactElement<{ className?: string }>;
    label: string;
  }
>(function TermButton({ icon, label, className, ...props }, ref) {
  return (
    <button
      ref={ref}
      type="button"
      data-focus="own"
      className={cn(
        'flex min-w-0 flex-1 items-center gap-3 rounded-lg px-2 py-2 text-start focus-visible:bg-white/10 [[data-tv]_&]:py-3',
        className
      )}
      {...props}
    >
      {React.cloneElement(icon, {
        className: 'flex-none text-lg text-[--muted]',
      })}
      <span className="truncate">{label}</span>
    </button>
  );
});

function useVoice(
  onHeard: (heard: string) => void,
  onWords: (words: string) => void
) {
  const listen = currentHost().listen;
  const [hearing, setHearing] = React.useState<Hearing | null>(null);
  const listening = React.useRef<AbortController | null>(null);
  React.useEffect(() => () => listening.current?.abort(), []);
  useAction(
    'back',
    () => {
      listening.current?.abort();
    },
    !!hearing
  );
  if (!listen) return null;
  const toggle = () => {
    if (listening.current) return listening.current.abort();
    const current = new AbortController();
    listening.current = current;
    setHearing({ level: 0, text: null });
    listen({
      hearing: (heard) => {
        setHearing(heard);
        if (heard.text) onWords(heard.text);
      },
      signal: current.signal,
    })
      .then((heard) => heard && onHeard(heard))
      .catch((e: Error) => toast(e.message))
      .finally(() => {
        listening.current = null;
        setHearing(null);
      });
  };
  const button = (
    <div className="relative flex-none">
      {hearing && (
        <span
          aria-hidden
          className="absolute inset-0 rounded-full bg-brand-500/40 transition-transform duration-100"
          style={{ transform: `scale(${1 + hearing.level * 0.6})` }}
        />
      )}
      <IconButton
        data-ui="search-voice"
        data-listening={!!hearing || undefined}
        autoFocus={!!currentHost().tv}
        intent={hearing ? 'primary' : 'gray-subtle'}
        className="relative rounded-full"
        icon={<BiMicrophone className="text-xl" />}
        aria-label={hearing ? t`Stop listening` : t`Search by voice`}
        aria-pressed={!!hearing}
        onClick={toggle}
      />
    </div>
  );
  return { hearing, button };
}
