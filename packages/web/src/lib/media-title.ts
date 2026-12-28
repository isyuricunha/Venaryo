import { usePageShown } from './page-shown';
import React from 'react';
import { fullTitle, itemSubtitle } from './format';
import type { BaseItemDto } from './jellyfin/types';

export type MediaTitle = { text: string };
export const MediaTitleContext = React.createContext<
  React.Dispatch<React.SetStateAction<MediaTitle | undefined>>
>(() => {});

export function useMediaTitle(item?: BaseItemDto) {
  const setTitle = React.useContext(MediaTitleContext);
  const shown = usePageShown();
  const title =
    !shown || !item
      ? ''
      : item.Type === 'Episode' && !item.SeriesName
        ? itemSubtitle(item)
        : fullTitle(item);
  React.useEffect(() => {
    if (!title) return;
    // An outgoing player may unmount after its destination has taken over.
    const current = { text: title };
    setTitle(current);
    return () =>
      setTitle((previous) => (previous === current ? undefined : previous));
  }, [setTitle, title]);
}
