import type { BaseItemDto } from '@/lib/jellyfin/types';
import type { TitleCard } from '@/lib/jellyfin/title-cards';

export type Order = 'relevance' | 'newest' | 'oldest' | 'title';

function released(item: BaseItemDto) {
  const date = item.PremiereDate && Date.parse(item.PremiereDate);
  if (typeof date === 'number' && Number.isFinite(date)) return date;
  return item.ProductionYear ? Date.UTC(item.ProductionYear, 0) : null;
}

/** Sort visible cards only. Relevance is the order of the server's stream. */
export function orderCards(cards: TitleCard[], order: Order, locale: string) {
  if (order === 'relevance') return cards;
  if (order === 'title') {
    const collator = new Intl.Collator(locale, {
      numeric: true,
      sensitivity: 'base',
    });
    return [...cards].sort((a, b) =>
      collator.compare(a.item.Name ?? '', b.item.Name ?? '')
    );
  }
  return [...cards].sort((a, b) => {
    const left = released(a.item);
    const right = released(b.item);
    if (left === null || right === null)
      return Number(left === null) - Number(right === null);
    return order === 'newest' ? right - left : left - right;
  });
}

/** Keep the selected title on screen after a layout change or a streamed update. */
export function resultPage(
  cards: TitleCard[],
  selected: string | undefined,
  size: number
) {
  const index = Math.max(
    0,
    selected ? cards.findIndex(({ item }) => item.Id === selected) : 0
  );
  const page = Math.floor(index / size);
  return {
    page,
    pages: Math.ceil(cards.length / size),
    visible: cards.slice(page * size, (page + 1) * size),
    current: cards[index],
  };
}
