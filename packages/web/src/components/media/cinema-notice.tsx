import React from 'react';
import { Trans } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { BiCameraMovie } from 'react-icons/bi';
import { useNear } from '@/hooks/use-in-view';
import { airDay, dateFormat } from '@/lib/format';
import type { JellyfinClient } from '@/lib/jellyfin/client';
import { useKey } from '@/lib/jellyfin/queries';
import { useFeature } from '@/lib/jellyfin/server-info';
import { useSession } from '@/lib/jellyfin/session';
import { usePageShown } from '@/lib/page-shown';
import type { BaseItemDto } from '@/lib/jellyfin/types';
import {
  CINEMA_FRESH_MS,
  CinemaBatch,
  cinemaExpiresAt,
  cinemaFreshFor,
  cinemaMovieId,
} from './cinema-batch';

const batches = new WeakMap<JellyfinClient, CinemaBatch>();

function load(client: JellyfinClient, id: string, signal: AbortSignal) {
  let batch = batches.get(client);
  if (!batch) {
    batch = new CinemaBatch((ids, signal) =>
      client.request('GET', '/Venaryo/Cinema', {
        query: { ids: ids.join(',') },
        signal,
        // These release dates are optional; failing to load them isn't a server outage.
        connectivity: false,
      })
    );
    batches.set(client, batch);
  }
  return batch.lookup(id, signal);
}

export function CinemaNotice({
  item,
  compact = false,
}: {
  item: BaseItemDto;
  compact?: boolean;
}) {
  const supported = useFeature('cinema');
  const shown = usePageShown();
  if (!supported || !shown) return null;
  const id = cinemaMovieId(item);
  return id ? <MovieNotice id={id} compact={compact} /> : null;
}

function MovieNotice({ id, compact }: { id: string; compact: boolean }) {
  const { client } = useSession();
  const [ref, near] = useNear<HTMLSpanElement>('300px', !compact);
  const heading = React.useId();
  const { data, dataUpdatedAt } = useQuery({
    queryKey: [...useKey(), 'cinema', id],
    enabled: near,
    queryFn: ({ signal }) => load(client, id, signal),
    staleTime: (query) => cinemaFreshFor(query.state.data),
    // Do not poll kept poster rows. Allow one delayed retry, even for a compact
    // card, so temporary saturation does not hide a known theatrical window.
    // Negative answers refresh sooner when a page is revisited or focused;
    // only the open title polls, including across midnight on a release day.
    refetchInterval: compact
      ? false
      : (query) => cinemaFreshFor(query.state.data),
    retry: 1,
    retryDelay: 35_000,
  });
  const until = cinemaExpiresAt(data, dataUpdatedAt);
  const [, tick] = React.useReducer((n) => n + 1, 0);
  React.useEffect(() => {
    if (!until) return;
    // Even on an open page with a failed refresh, never keep an expired badge.
    const timer = setTimeout(
      tick,
      Math.max(0, Math.min(until - Date.now(), CINEMA_FRESH_MS))
    );
    return () => clearTimeout(timer);
  }, [until]);
  if (!near)
    return (
      <span
        aria-hidden
        ref={ref}
        className="absolute inset-0 pointer-events-none"
      />
    );
  if (!data || until <= Date.now()) return null;

  if (compact)
    return (
      <span
        data-ui="cinema-badge"
        className="pointer-events-none absolute start-2 top-2 z-[2] max-w-[calc(100%_-_2.75rem)] truncate rounded bg-amber-300 px-1.5 py-0.5 text-xs font-semibold text-black shadow"
      >
        <Trans>Cinema</Trans>
      </span>
    );
  const date =
    data.release &&
    dateFormat({ dateStyle: 'short' }).format(airDay(data.release.date));
  return (
    <aside
      role="note"
      aria-labelledby={heading}
      data-ui="cinema-notice"
      className="flex w-full max-w-2xl items-start gap-2.5 rounded-lg border border-amber-300/30 bg-amber-950/80 px-3 py-2.5 text-start text-sm text-amber-100 sm:gap-3 sm:px-4 sm:py-3"
    >
      <BiCameraMovie
        aria-hidden
        className="mt-0.5 shrink-0 text-xl text-amber-300"
      />
      <div className="min-w-0 [overflow-wrap:anywhere]">
        <strong id={heading} className="block text-amber-200">
          <Trans>Recent theatrical release</Trans>
        </strong>
        <p>
          <Trans>
            Some versions may have lower picture or sound quality. Release dates
            vary by country.
          </Trans>
        </p>
        <p className="mt-1">
          {data.release?.format === 'digital' ? (
            <Trans>Digital release expected on {date}.</Trans>
          ) : data.release ? (
            <Trans>Physical release expected on {date}.</Trans>
          ) : (
            <Trans>No digital or physical release date is listed.</Trans>
          )}
        </p>
      </div>
    </aside>
  );
}
