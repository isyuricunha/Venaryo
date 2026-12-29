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
import type { BaseItemDto } from '@/lib/jellyfin/types';

type Notice = {
  until: number;
  release: { date: string; format: 'digital' | 'physical' } | null;
} | null;

// Combine queries from cards mounted together, keeping the cache per movie.
const batches = new WeakMap<
  JellyfinClient,
  Map<string, (value: Notice) => void>
>();
function load(client: JellyfinClient, id: string): Promise<Notice> {
  return new Promise((resolve) => {
    let batch = batches.get(client);
    if (!batch) {
      const entries = new Map<string, (value: Notice) => void>();
      batches.set(client, entries);
      batch = entries;
      setTimeout(async () => {
        if (batches.get(client) === entries) batches.delete(client);
        const ids = [...entries.keys()].join(',');
        const result = await client
          .get<Record<string, Notice>>('/Venaryo/Cinema', { ids })
          .catch(() => null);
        entries.forEach((done, key) => done(result?.[key] ?? null));
      }, 25);
    }
    const previous = batch.get(id);
    batch.set(id, (value) => {
      previous?.(value);
      resolve(value);
    });
    if (batch.size === 8) batches.delete(client);
  });
}

export function CinemaNotice({
  item,
  compact = false,
}: {
  item: BaseItemDto;
  compact?: boolean;
}) {
  if (item.Type !== 'Movie') return null;
  const id = item.ProviderIds?.Tmdb || item.ProviderIds?.Imdb;
  if (!id || !/^(?:tt\d{7,10}|[1-9]\d{0,8})$/.test(id)) return null;
  const year = item.ProductionYear || Number(item.PremiereDate?.slice(0, 4));
  if (year && year < new Date().getFullYear() - 1) return null;
  return <MovieNotice id={id} compact={compact} />;
}

const refresh = 12 * 3600000;

function MovieNotice({ id, compact }: { id: string; compact: boolean }) {
  const { client } = useSession();
  const supported = useFeature('cinema');
  const [ref, near] = useNear<HTMLSpanElement>('300px', !compact);
  const { data } = useQuery({
    queryKey: [...useKey(), 'cinema', id],
    enabled: supported && near,
    queryFn: () => load(client, id),
    staleTime: refresh,
    refetchInterval: refresh,
  });
  const until = data?.until;
  const [, tick] = React.useReducer((n) => n + 1, 0);
  React.useEffect(() => {
    if (!until) return;
    let timer: ReturnType<typeof setTimeout>;
    function check() {
      const delay = until! - Date.now();
      if (delay <= 0) tick();
      else timer = setTimeout(check, Math.min(delay, refresh));
    }
    check();
    return () => clearTimeout(timer);
  }, [until]);
  if (!near)
    return <span ref={ref} className="absolute inset-0 pointer-events-none" />;
  if (!supported || !data || data.until <= Date.now()) return null;
  if (compact)
    return (
      <span
        data-ui="cinema-badge"
        className="pointer-events-none absolute start-2 top-2 z-[2] rounded bg-amber-300 px-1.5 py-0.5 text-xs font-semibold text-black shadow"
      >
        <Trans>Cinema</Trans>
      </span>
    );
  const date =
    data.release &&
    dateFormat({ dateStyle: 'short' }).format(airDay(data.release.date));
  return (
    <aside
      data-ui="cinema-notice"
      className="flex max-w-2xl items-start gap-3 rounded-lg border border-amber-300/30 bg-amber-950/80 px-4 py-3 text-start text-sm text-amber-100"
    >
      <BiCameraMovie
        aria-hidden
        className="mt-0.5 shrink-0 text-xl text-amber-300"
      />
      <div>
        <strong className="block text-amber-200">
          <Trans>Possible cinema recording</Trans>
        </strong>
        <Trans>
          This film may have been recorded in a cinema. Picture and sound
          quality may be poor.
        </Trans>{' '}
        {data.release?.format === 'digital' ? (
          <Trans>Digital release expected on {date}.</Trans>
        ) : data.release ? (
          <Trans>Physical release expected on {date}.</Trans>
        ) : (
          <Trans>No digital or physical release date has been confirmed.</Trans>
        )}
      </div>
    </aside>
  );
}
