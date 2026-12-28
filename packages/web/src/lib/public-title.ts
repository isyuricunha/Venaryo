type ShareItem = {
  Id?: string | null;
  Type?: string | null;
  ProviderIds?: Record<string, string | null> | null;
};
function shareOrigin(origin: string | null | undefined) {
  if (!origin) return;

  try {
    const url = new URL(origin);
    if (
      !['https:', 'http:'].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.pathname !== '/' ||
      url.search ||
      url.hash
    )
      return;
    return url.origin;
  } catch {
    return;
  }
}

/** A public share URL contains a canonical public IMDb identity only. */
export function publicTitleUrl(
  origin: string | null | undefined,
  item: ShareItem
) {
  const kind =
    item.Type === 'Movie'
      ? 'movie'
      : item.Type === 'Series'
        ? 'series'
        : undefined;
  const id = item.ProviderIds?.Imdb;
  if (!kind || !id || !/^tt(?:[0-9]{7}|[1-9][0-9]{7,9})$/.test(id) || !origin)
    return;
  const base = shareOrigin(origin);
  if (base) return base + '/title/' + kind + '/' + id;
}

export function catalogTitleId(item: ShareItem) {
  if (item.Type !== 'Movie' && item.Type !== 'Series') return;
  return item.Id && /^(?:b2[0-9a-f]{30}|a1[12][0-9a-f]{29})$/.test(item.Id)
    ? item.Id
    : undefined;
}

export function catalogTitleUrl(
  origin: string | null | undefined,
  token: string
) {
  const base = shareOrigin(origin);
  if (base && /^[0-9a-f]{64}$/.test(token))
    return base + '/title/catalog/' + token;
}

/** Accept only a canonical movie/series ID, never a redirect,
 * account identifier, arbitrary path, or play command. */
export function sharedTitleTarget(search: string): string | undefined {
  const values = new URLSearchParams(search).getAll('venaryoTitle');
  if (values.length !== 1) return;
  const id = values[0];
  return /^(?:a1[12][0-9a-f]{15}ffffffff000000|b2[0-9a-f]{30})$/.test(id)
    ? id
    : undefined;
}
