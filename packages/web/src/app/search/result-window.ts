const MIN_NON_TV_RESULTS = 8;

/** Keep complete rows when possible; TVs retain their existing page capacity. */
export function searchPageSize({
  columns,
  list,
  narrow,
  tv,
}: {
  columns: number;
  list: boolean;
  narrow: boolean;
  tv: boolean;
}) {
  if (list) return tv ? (narrow ? 4 : 6) : MIN_NON_TV_RESULTS;
  if (tv) return columns * 2;
  return columns * Math.max(2, Math.ceil(MIN_NON_TV_RESULTS / columns));
}
