import React from 'react';
import { t } from '@lingui/core/macro';
import {
  LuArrowDownWideNarrow,
  LuCheck,
  LuChevronDown,
  LuChevronLeft,
  LuChevronRight,
  LuFilm,
  LuLayoutGrid,
  LuList,
  LuTvMinimal,
} from 'react-icons/lu';
import { DropdownMenu, DropdownMenuItem } from '@aiostreams/ui/dropdown-menu';
import { IconButton } from '@aiostreams/ui/button';
import { cn } from '@aiostreams/ui/core/styling';
import { focusOn, useAction, usingKeys } from '@/lib/input';
import { formatLocale } from '@/lib/i18n';
import {
  titleCards,
  titleGrouping,
  type TitleCard,
} from '@/lib/jellyfin/title-cards';
import { useSession } from '@/lib/jellyfin/session';
import { useServerInfo } from '@/lib/jellyfin/server-info';
import { settings, useSetting } from '@/lib/settings';
import { cardImages, cardShape, animatedPosterOf } from '@/lib/artwork/urls';
import { itemSubtitle, itemTitle, progressOf } from '@/lib/format';
import { href, itemPath, navigate } from '@/lib/paths';
import type { BaseItemDto } from '@/lib/jellyfin/types';
import { CardPreviewHost } from '@/components/media/card-preview';
import { ChannelCard } from '@/features/live-tv/channel-card';
import { BATCH } from '@/features/live-tv/channel-list';
import { useNow, useSchedules } from '@/features/live-tv/live-tv';
import { MediaRow } from '@/components/media/media-row';
import { PosterCard } from '@/components/media/cards';
import { ItemMenu } from '@/components/media/item-menu';
import { PeopleRow } from '@/components/media/people';
import { orderCards, resultPage, type Order } from './results';
import { SearchList, titleInfo } from './search-list';

function nameWords(text: string): string[] {
  return (
    text
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? []
  );
}

interface ResultsProps {
  query: string;
  combine: boolean;
  titles: BaseItemDto[];
  people: BaseItemDto[];
  collections: BaseItemDto[];
  episodes: BaseItemDto[];
  channels: BaseItemDto[];
  onPick(): void;
  empty: React.ReactNode;
}

type Kind =
  'all' | 'Movie' | 'Series' | 'Person' | 'BoxSet' | 'Episode' | 'TvChannel';

interface ResultTab {
  key: Kind;
  label: string;
  count: number;
  icon?: React.ReactNode;
}

export function SearchResults({
  query,
  combine,
  titles,
  people,
  collections,
  episodes,
  channels,
  onPick,
  empty,
}: ResultsProps) {
  const { stock, features } = useServerInfo();
  const grouping = titleGrouping(!!features.canonicalTitles, !stock);
  const [filter, setFilter] = React.useState<Kind>('all');
  const [order, setOrder] = React.useState<Order>('relevance');
  const [list, setList] = React.useState(false);
  const [selected, setSelected] = React.useState<string>();
  const [size] = useSetting(settings.interface.posterSize);
  const box = React.useRef<HTMLDivElement>(null);
  const [width, setWidth] = React.useState(0);
  React.useLayoutEffect(() => {
    const el = box.current!;
    setWidth(el.clientWidth);
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width) setWidth(entry.contentRect.width);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  // Two complete rows, also when the navigation or poster preference changes.
  const target = { small: 135, medium: 166, large: 214 }[size];
  const columns = Math.max(2, Math.min(12, Math.round((width + 16) / target)));
  const perPage = list ? (width < 640 ? 4 : 6) : columns * 2;
  const cards = React.useMemo(
    () => titleCards(titles, grouping),
    [titles, grouping]
  );
  // People also match aliases and near spellings. Only include names the query can describe.
  const words = nameWords(query);
  const named = people.filter((person) => {
    const parts = nameWords(person.Name ?? '');
    return words.every((q) => parts.some((w) => w.startsWith(q)));
  });
  const peopleFirst = named.some(
    (person) => nameWords(person.Name ?? '').join(' ') === words.join(' ')
  );
  const total =
    cards.length +
    named.length +
    collections.length +
    episodes.length +
    channels.length;
  const tabs: ResultTab[] = [
    { key: 'all', label: t`All`, count: total },
    {
      key: 'Movie',
      label: t`Movies`,
      count: cards.filter((c) => c.item.Type === 'Movie').length,
      icon: <LuFilm />,
    },
    {
      key: 'Series',
      label: t`Shows`,
      count: cards.filter((c) => c.item.Type === 'Series').length,
      icon: <LuTvMinimal />,
    },
    { key: 'Person', label: t`People`, count: named.length },
    { key: 'BoxSet', label: t`Collections`, count: collections.length },
    { key: 'Episode', label: t`Episodes`, count: episodes.length },
    { key: 'TvChannel', label: t`Channels`, count: channels.length },
  ];
  const active = tabs.find((tab) => tab.key === filter && tab.count) ?? tabs[0];
  const show = (kind: Kind) => active.key === 'all' || active.key === kind;
  const sorted = orderCards(
    cards.filter((c) => active.key === 'all' || c.item.Type === active.key),
    order,
    formatLocale()
  );
  const separate = !combine && !list && active.key === 'all';
  const { page, pages, visible, current } = resultPage(
    sorted,
    selected,
    perPage
  );
  const showingList = list && !!current;
  const focusNext = React.useRef<'layout' | 'page' | null>(null);
  function changeLayout(next: boolean) {
    if (next === list) return;
    focusNext.current = 'layout';
    setList(next);
  }
  useAction('back', () => changeLayout(false), showingList);
  React.useLayoutEffect(() => {
    const root = box.current;
    if (!focusNext.current || !root) return;
    const paged = focusNext.current === 'page';
    focusNext.current = null;
    if (paged) root.scrollIntoView({ block: 'start' });
    const next = root.querySelector<HTMLElement>(
      showingList
        ? paged
          ? '[data-ui=search-list-item]'
          : '[data-ui=search-details]'
        : '[data-selected] [data-ui=poster-card]'
    );
    if (!next) return;
    if (usingKeys()) focusOn(next);
    else {
      next.focus({ preventScroll: true });
      if (!paged) next.scrollIntoView({ block: 'nearest' });
    }
  }, [showingList, page]);
  const pick = (item: BaseItemDto) => {
    onPick();
    navigate(itemPath(item));
  };
  const peopleRow = show('Person') && named.length > 0 && (
    <PeopleRow
      id="search:people"
      title={t`People`}
      people={named.map((person) => ({
        person: {
          Id: person.Id,
          Name: person.Name,
          PrimaryImageTag: person.ImageTags?.Primary,
        },
      }))}
    />
  );
  const go = (n: number) => {
    focusNext.current = 'page';
    setSelected(sorted[n * perPage].item.Id);
  };
  return (
    <div ref={box} className="scroll-mt-[calc(var(--top-bar,0px)+1rem)]">
      {!total ? (
        empty
      ) : (
        <>
          <SearchToolbar
            tabs={tabs}
            active={active}
            list={list}
            order={order}
            hasTitles={!!sorted.length}
            onFilter={(kind) => {
              setFilter(kind);
              setSelected(undefined);
            }}
            onOrder={(value) => {
              setOrder(value);
              setSelected(undefined);
            }}
            changeLayout={changeLayout}
          />
          <div className="space-y-8">
            {peopleFirst && peopleRow}
            {showingList ? (
              <SearchList
                cards={visible}
                current={current}
                onPick={pick}
                onClose={() => changeLayout(false)}
              />
            ) : separate ? (
              <CardPreviewHost>
                <ResultRow
                  id="search:movies"
                  current={current}
                  title={t`Movies`}
                  cards={sorted.filter((c) => c.item.Type === 'Movie')}
                  onPick={pick}
                />
                <ResultRow
                  id="search:shows"
                  current={current}
                  title={t`Shows`}
                  cards={sorted.filter((c) => c.item.Type === 'Series')}
                  onPick={pick}
                />
              </CardPreviewHost>
            ) : (
              !!visible.length && (
                <div
                  data-ui="card-grid"
                  data-size={size}
                  data-shape="poster"
                  data-nav-group
                  data-nav-wrap
                  className="grid gap-x-3 gap-y-6 sm:gap-x-4"
                  style={{
                    gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
                  }}
                >
                  {visible.map((card, i) => (
                    <div
                      key={card.item.Id}
                      data-selected={card === current || undefined}
                      className="search-tile"
                      style={{
                        animationDelay: `${Math.min(180, i * 22)}ms`,
                      }}
                    >
                      <ResultPoster card={card} onPick={pick} />
                    </div>
                  ))}
                </div>
              )
            )}
            {!separate && pages > 1 && (
              <div
                data-ui="search-pages"
                className="flex items-center justify-center gap-4 text-sm tabular-nums text-white/75"
              >
                <IconButton
                  intent="gray-subtle"
                  className="rounded-full"
                  aria-label={t`Previous`}
                  disabled={!page}
                  icon={<LuChevronLeft className="rtl:rotate-180" />}
                  onClick={() => go(page - 1)}
                />
                <span aria-live="polite">
                  {page + 1} / {pages}
                </span>
                <IconButton
                  intent="gray-subtle"
                  className="rounded-full"
                  aria-label={t`Next`}
                  disabled={page + 1 >= pages}
                  icon={<LuChevronRight className="rtl:rotate-180" />}
                  onClick={() => go(page + 1)}
                />
              </div>
            )}
            <CardPreviewHost>
              {show('BoxSet') && (
                <ResultRow
                  id="search:collections"
                  title={t`Collections`}
                  cards={titleCards(collections, false)}
                />
              )}
              {show('Episode') && (
                <ResultRow
                  id="search:episodes"
                  title={t`Episodes`}
                  cards={titleCards(episodes, false)}
                />
              )}
            </CardPreviewHost>
            {!peopleFirst && peopleRow}
            {show('TvChannel') && !!channels.length && (
              <ChannelRow items={channels} />
            )}
          </div>
        </>
      )}
    </div>
  );
}

function SearchToolbar({
  tabs,
  active,
  list,
  order,
  hasTitles,
  onFilter,
  onOrder,
  changeLayout,
}: {
  tabs: ResultTab[];
  active: ResultTab;
  list: boolean;
  order: Order;
  hasTitles: boolean;
  onFilter(kind: Kind): void;
  onOrder(value: Order): void;
  changeLayout(list: boolean): void;
}) {
  return (
    <div
      data-ui="search-toolbar"
      className="mb-5 flex items-center justify-between gap-2 border-b border-white/15"
    >
      <div
        role="group"
        aria-label={t`Filter`}
        data-ui="search-filters"
        data-nav-group
        className="flex min-w-0 gap-4 overflow-x-auto scrollbar-hide sm:flex-wrap sm:gap-x-7 sm:gap-y-0"
      >
        {tabs
          .filter((tab) => tab.count > 0)
          .map((tab) => (
            <button
              type="button"
              key={tab.key}
              data-ui="search-filter"
              data-kind={tab.key}
              aria-pressed={active === tab}
              aria-live={tab.key === 'all' ? 'polite' : undefined}
              className="relative flex h-12 flex-none items-center gap-1.5 rounded-t-md text-sm font-medium text-white/65 transition-colors hover:text-white sm:h-14 sm:gap-2 sm:text-base"
              onClick={() => onFilter(tab.key)}
            >
              {tab.icon && (
                <span aria-hidden className="hidden sm:block">
                  {tab.icon}
                </span>
              )}
              {tab.label}
              <span
                data-ui="search-count"
                className="rounded-md bg-white/[0.07] px-1.5 py-0.5 text-xs font-semibold tabular-nums"
              >
                {tab.count}
              </span>
            </button>
          ))}
      </div>
      {hasTitles && (
        <div className="flex flex-none items-center sm:gap-4">
          <OrderMenu value={order} onChange={onOrder} />
          <div className="flex items-center gap-0.5 sm:border-s sm:border-white/15 sm:ps-4">
            {[false, true].map((mode) => {
              const label = mode ? t`List with preview` : t`Poster grid`;
              return (
                <button
                  type="button"
                  key={String(mode)}
                  data-ui="search-view"
                  data-view={mode ? 'list' : 'grid'}
                  aria-label={label}
                  title={label}
                  aria-pressed={mode === list}
                  className={cn(
                    'grid size-11 place-items-center rounded-lg text-xl transition-colors sm:size-9',
                    mode === list
                      ? 'bg-white/10 text-white max-sm:hidden'
                      : 'text-white/65 hover:bg-white/5 hover:text-white'
                  )}
                  onClick={() => changeLayout(mode)}
                >
                  {mode ? <LuList /> : <LuLayoutGrid />}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

function OrderMenu({
  value,
  onChange,
}: {
  value: Order;
  onChange(value: Order): void;
}) {
  const options: Record<Order, string> = {
    relevance: t`Relevance`,
    newest: t`Newest first`,
    oldest: t`Oldest first`,
    title: t`Title A–Z`,
  };
  return (
    <DropdownMenu
      align="end"
      trigger={
        <button
          type="button"
          data-ui="search-sort"
          aria-label={[t`Sort by`, options[value]].join(' · ')}
          className="flex h-11 min-w-11 items-center justify-center gap-2 rounded-md text-sm font-medium text-white/75 transition-colors hover:text-white"
        >
          <LuArrowDownWideNarrow className="text-xl" />
          <span className="hidden sm:block">{options[value]}</span>
          <LuChevronDown className="hidden sm:block" />
        </button>
      }
    >
      {(Object.keys(options) as Order[]).map((key) => (
        <DropdownMenuItem
          key={key}
          data-order={key}
          onClick={() => onChange(key)}
        >
          {options[key]}
          {key === value && <LuCheck className="ms-auto text-brand-400" />}
        </DropdownMenuItem>
      ))}
    </DropdownMenu>
  );
}

function ResultPoster({
  card: { item, alternatives },
  wide,
  onPick,
}: {
  card: TitleCard;
  wide?: boolean;
  onPick?: (item: BaseItemDto) => void;
}) {
  const { client } = useSession();
  const shape = wide ? 'landscape' : cardShape(item);
  return (
    <ItemMenu item={item} alternatives={alternatives}>
      <PosterCard
        item={item}
        href={href(itemPath(item))}
        onClick={
          onPick
            ? (e) => {
                // Keep the real item URL for new tabs and modified clicks.
                if (
                  e.button ||
                  e.metaKey ||
                  e.ctrlKey ||
                  e.altKey ||
                  e.shiftKey
                )
                  return;
                e.preventDefault();
                onPick(item);
              }
            : undefined
        }
        shape={shape}
        image={(width) => cardImages(client, item, shape, { maxWidth: width })}
        animated={animatedPosterOf(item)}
        title={itemTitle(item)}
        subtitle={onPick ? titleInfo(item) : itemSubtitle(item)}
        itemType={item.Type}
        watched={item.UserData?.Played}
        favourite={item.UserData?.IsFavorite}
        unwatched={item.UserData?.UnplayedItemCount ?? undefined}
        progress={progressOf(item)}
      />
    </ItemMenu>
  );
}

function ResultRow({
  current,
  id,
  title,
  cards,
  onPick,
}: {
  current?: TitleCard;
  id: string;
  title: string;
  cards: TitleCard[];
  onPick?: (item: BaseItemDto) => void;
}) {
  const wide =
    cards.filter((c) => cardShape(c.item) === 'landscape').length >
    cards.length / 2;
  return (
    <MediaRow
      id={id}
      title={title}
      startIndex={current ? Math.max(0, cards.indexOf(current)) : undefined}
      shape={wide ? 'wide' : 'poster'}
    >
      {cards.map((card) => (
        <div key={card.item.Id} data-selected={card === current || undefined}>
          <ResultPoster card={card} wide={wide} onPick={onPick} />
        </div>
      ))}
    </MediaRow>
  );
}

function ChannelRow({ items }: { items: BaseItemDto[] }) {
  const schedules = useSchedules([items.slice(0, BATCH).map((c) => c.Id!)]);
  const now = useNow();
  return (
    <MediaRow id="search:channels" title={t`Channels`} shape="wide">
      {items.map((channel) => (
        <ChannelCard
          key={channel.Id}
          channel={channel}
          programmes={schedules.get(channel.Id!)}
          now={now}
        />
      ))}
    </MediaRow>
  );
}
