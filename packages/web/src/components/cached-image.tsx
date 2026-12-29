import React from 'react';
import { isAndroidTvEdition, sharedRowVisibility } from '@/lib/android-tv';
import { useSavedSrc } from '@/lib/cache/images';
import { RowScroller, ScrollRoot, useNear, watch } from '@/hooks/use-in-view';

const observeRow = sharedRowVisibility<Element>((row, root, notify) =>
  // eslint-disable-next-line lingui/no-unlocalized-strings -- observer margin
  watch(row, root === row ? null : root, '240px 1px', (entry) =>
    notify(entry.isIntersecting)
  )
);

/** An `<img>` that shows the device's saved copy, and saves what it loads. */
export function CachedImage({
  src,
  loading,
  style,
  ref,
  ...props
}: React.ComponentProps<'img'>) {
  // A lazy image waits until it nears the screen, as the browser would.
  const reversible = isAndroidTvEdition() && loading === 'lazy';
  const [view, sticky] = useNear<HTMLImageElement>(
    '300px',
    reversible || loading !== 'lazy'
  );
  const root = React.useContext(ScrollRoot);
  const row = React.useContext(RowScroller);
  const [vertical, setVertical] = React.useState(false);
  const [horizontal, setHorizontal] = React.useState(false);
  React.useEffect(() => {
    const el = view.current;
    if (!reversible || !el) return;
    const scroller = row?.current;
    if (!scroller) {
      setHorizontal(true);
      // eslint-disable-next-line lingui/no-unlocalized-strings -- observer margin
      return watch(el, root, '240px 0px', (entry) =>
        setVertical(entry.isIntersecting)
      );
    }
    const stop = observeRow(scroller, root, setVertical);
    // eslint-disable-next-line lingui/no-unlocalized-strings -- observer margin
    const stopRow = watch(el, scroller, '0px 50%', (entry) =>
      setHorizontal(entry.isIntersecting)
    );
    return () => {
      stop();
      stopRow();
    };
  }, [reversible, root, row, view]);
  const near = reversible ? vertical && horizontal : sticky;
  const saved = useSavedSrc(src, near);
  const shown = near ? saved : undefined;
  const refs = React.useCallback(
    (el: HTMLImageElement | null) => {
      view.current = el;
      if (typeof ref === 'function') return ref(el);
      if (ref) ref.current = el;
    },
    [view, ref]
  );
  return (
    <img
      {...props}
      ref={refs}
      src={shown}
      loading={reversible ? 'lazy' : undefined}
      // Without a source an image would show its alt text while looking.
      style={shown === undefined ? { ...style, visibility: 'hidden' } : style}
    />
  );
}
