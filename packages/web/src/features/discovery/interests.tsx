import { LANGUAGES, languageName } from '@/lib/languages';
import React from 'react';
import { t } from '@lingui/core/macro';
import {
  useQuery,
  useMutation,
  useQueryClient,
  useIsMutating,
} from '@tanstack/react-query';
import { BiBell, BiBellPlus, BiLike, BiDislike, BiHide } from 'react-icons/bi';
import type { IconType } from 'react-icons';
import { toast } from 'sonner';
import { useKey } from '@/lib/jellyfin/queries';
import { useReachable } from '@/lib/jellyfin/connection';
import { useFeature } from '@/lib/jellyfin/server-info';
import { useSession } from '@/lib/jellyfin/session';
import type { GlobalNoticePage } from '@/features/notices/model';
import { navigate, to, versionsPath } from '@/lib/paths';

type Reaction = 'like' | 'dislike' | 'hide';
export type Interest = {
  item: string;
  reaction: Reaction | null;
  followed: number | null;
};
type Preferences = {
  language: string;
  resolution: string;
  discord: boolean;
  items: Interest[];
};
type Action =
  | { action: 'react'; item: string; value: Reaction | null }
  | { action: 'follow'; item: string; value: boolean }
  | {
      action: 'preferences';
      language: string;
      resolution: string;
      webhook?: string;
    }
  | { action: 'read'; alert: string };
const path = '/Venaryo/Notices/Discovery';

export function useInterests(enabled = true) {
  const { client } = useSession();
  const supported = useFeature('discovery');
  return useQuery({
    queryKey: [...useKey(), 'interests'],
    enabled: enabled && supported,
    staleTime: 60000,
    queryFn: () => client.get<Preferences>(path),
  });
}

function useChange(item?: string) {
  const { client } = useSession();
  const key = useKey();
  const cache = useQueryClient();
  return useMutation({
    mutationKey: [...key, 'interest-write', item ?? null],
    // A click while offline must not be replayed after the viewer changes
    // profiles or reconnects. The controls also disable while unreachable.
    networkMode: 'always',
    retry: false,
    mutationFn: (body: Action) =>
      client.request('POST', path, { body, connectivity: false }),
    onError: () => {
      toast.error(t`Could not save preferences. Try again.`);
    },
    onSuccess: async (_result, action) => {
      const queries = ['interests', 'notices'];
      if (action.action === 'follow') queries.push('upcoming', 'calendar');
      await Promise.all(
        queries.map((k) => cache.invalidateQueries({ queryKey: [...key, k] }))
      );
    },
  });
}

/**
 * Lives with the title, not its portal. Closing More cannot release a write's
 * pending state or stop the active preference query from being refreshed.
 */
export function useTitleInterests(id: string | undefined, enabled: boolean) {
  const interests = useInterests(enabled);
  const change = useChange(id);
  const online = useReachable();
  const cache = useQueryClient();
  const filter = {
    mutationKey: [...useKey(), 'interest-write', id ?? null],
    exact: true,
  };
  const writes = useIsMutating(filter);
  const pending = writes > 0 || interests.isFetching;
  return {
    interests,
    online,
    pending,
    mutate(action: Extract<Action, { item: string }>) {
      // Check the cache again on click, including before React has committed
      // the pending state of another action for this server/profile/item.
      if (
        !enabled ||
        !online ||
        !id ||
        action.item !== id ||
        pending ||
        interests.isError ||
        cache.isMutating(filter)
      )
        return;
      change.mutate(action);
    },
  };
}

const button =
  'inline-flex min-h-10 items-center justify-center gap-2 rounded-full bg-white/10 px-4 text-sm font-medium hover:bg-white/20 focus-visible:outline aria-pressed:bg-white aria-pressed:text-black disabled:opacity-50';
function MenuAction({
  name,
  label,
  icon: Icon,
  pressed,
  offline,
  pending,
  onSelect,
}: {
  name: string;
  label: string;
  icon: IconType;
  pressed?: boolean;
  offline?: boolean;
  pending?: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      data-ui="item-more-action"
      data-name={name}
      data-active={pressed || undefined}
      aria-pressed={pressed}
      aria-disabled={offline || pending || undefined}
      disabled={offline}
      onClick={() => {
        if (!pending) onSelect();
      }}
      className="group flex min-w-0 flex-col items-center gap-1.5 rounded-lg text-center text-xs text-gray-300 focus-visible:outline focus-visible:outline-2 aria-disabled:opacity-50"
    >
      <span className="inline-flex size-11 shrink-0 items-center justify-center rounded-full bg-white/10 text-xl text-white group-hover:bg-white/20 group-aria-pressed:bg-white group-aria-pressed:text-black">
        <Icon aria-hidden="true" />
      </span>
      <span className="max-w-full [overflow-wrap:anywhere]">{label}</span>
    </button>
  );
}

export function InterestMenuActions({
  id,
  series,
  onLeave,
  controller,
}: {
  id: string;
  series: boolean;
  onLeave: () => void;
  controller: ReturnType<typeof useTitleInterests>;
}) {
  const { interests, online, pending, mutate } = controller;
  const { data } = interests;
  const section =
    'mt-4 border-t border-white/10 py-4 first:mt-0 first:border-t-0';
  // A failed refresh after a write leaves cached toggles potentially stale.
  if (!data || (online && interests.isError)) {
    return (
      <div data-ui="item-interest-status" className={section}>
        <p role="status" className="text-sm text-gray-300">
          {!online
            ? t`Connect to load your preferences.`
            : interests.isError
              ? t`Could not load your preferences.`
              : t`Loading…`}
        </p>
        {online && interests.isError && (
          <button
            type="button"
            className="mt-1 min-h-10 rounded px-2 text-sm underline focus-visible:outline"
            onClick={() => void interests.refetch()}
            disabled={interests.isFetching}
          >
            {t`Try again`}
          </button>
        )}
      </div>
    );
  }
  const current = data.items.find((i) => i.item === id);
  const followed = !!current?.followed;
  const choices = [
    ['like', t`I like this`, BiLike],
    ['dislike', t`I dislike this`, BiDislike],
    ['hide', t`Not interested`, BiHide],
  ] as const;
  return (
    <div
      data-ui="item-interests"
      className={section + ' grid grid-cols-3 gap-3 min-[380px]:grid-cols-4'}
    >
      {series && (
        <MenuAction
          name="follow"
          label={followed ? t`Following` : t`Follow series`}
          icon={BiBell}
          pressed={followed}
          offline={!online}
          pending={pending}
          onSelect={() =>
            mutate({ action: 'follow', item: id, value: !followed })
          }
        />
      )}
      {choices.map(([value, label, Icon]) => (
        <MenuAction
          key={value}
          name={value}
          label={label}
          icon={Icon}
          pressed={current?.reaction === value}
          offline={!online}
          pending={pending}
          onSelect={() =>
            mutate({
              action: 'react',
              item: id,
              value: current?.reaction === value ? null : value,
            })
          }
        />
      ))}
      {series && followed && (
        <MenuAction
          name="episode-alerts"
          icon={BiBellPlus}
          label={t`Episode alerts`}
          onSelect={() => {
            onLeave();
            navigate(to.notices);
          }}
        />
      )}
    </div>
  );
}

const field = 'rounded-lg border border-white/20 bg-neutral-900 p-2 text-white';
function PreferencesForm({ data }: { data: Preferences }) {
  const change = useChange();
  const online = useReachable();
  const [language, setLanguage] = React.useState(data.language);
  const [resolution, setResolution] = React.useState(data.resolution);
  const [hook, setHook] = React.useState('');
  const [remove, setRemove] = React.useState(false);
  return (
    <details className="rounded-xl bg-white/5 p-4">
      <summary className="cursor-pointer font-medium">{t`Episode alerts`}</summary>
      <form
        className="mt-4 grid gap-3 text-sm"
        onSubmit={(e) => {
          e.preventDefault();
          if (!online || change.isPending) return;
          change.mutate(
            {
              action: 'preferences',
              language,
              resolution,
              webhook: remove ? '' : hook.trim() || undefined,
            },
            {
              onSuccess: () => {
                setHook('');
                setRemove(false);
                toast.success(t`Preferences saved`);
              },
            }
          );
        }}
      >
        <p className="text-gray-300">{t`Follow a series to receive alerts here when a new episode matches both filters. Enable device notifications above for background alerts.`}</p>
        <div className="flex flex-wrap gap-4">
          <label className="grid gap-1">
            {t`Audio language`}
            <select
              className={field}
              value={language}
              onChange={(e) => setLanguage(e.target.value)}
            >
              <option value="">{t`Any language`}</option>
              {LANGUAGES.map((l) => (
                <option key={l.name} value={l.name}>
                  {languageName(l)}
                </option>
              ))}
            </select>
          </label>
          <label className="grid gap-1">
            {t`Resolution`}
            <select
              className={field}
              value={resolution}
              onChange={(e) => setResolution(e.target.value)}
            >
              <option value="">{t`Any resolution`}</option>
              {['720p', '1080p', '2160p'].map((r) => (
                <option key={r}>{r}</option>
              ))}
            </select>
          </label>
        </div>
        <label className="grid gap-1">
          {t`Discord webhook (optional)`}
          <input
            type="password"
            autoComplete="off"
            className={field}
            disabled={remove}
            value={hook}
            onChange={(e) => setHook(e.target.value)}
            placeholder={
              data.discord ? t`Connected` : 'https://discord.com/api/webhooks/…'
            }
          />
        </label>
        <p className="text-gray-300">{t`Everyone in that channel can see your episode alerts.`}</p>
        {data.discord && (
          <label>
            <input
              type="checkbox"
              checked={remove}
              onChange={(e) => setRemove(e.target.checked)}
            />{' '}
            {t`Disconnect Discord`}
          </label>
        )}
        <button
          className={button + ' justify-self-start'}
          disabled={!online || change.isPending}
        >{t`Save`}</button>
      </form>
    </details>
  );
}

export function EpisodeInbox({
  episodes,
}: {
  episodes: GlobalNoticePage['episodes'];
}) {
  const { data } = useInterests();
  const change = useChange();
  const { user } = useSession();
  const supported = useFeature('discovery');
  const online = useReachable();
  if (!supported) return null;
  return (
    <section className="mb-6 w-full max-w-3xl space-y-3">
      {data && <PreferencesForm key={user.Id} data={data} />}
      {episodes?.map((a) => (
        <article
          key={a.id}
          data-notice-id={a.id}
          tabIndex={-1}
          className="flex flex-wrap items-center gap-3 rounded-xl border border-white/10 p-4"
        >
          <div className="me-auto min-w-0 max-w-full [overflow-wrap:anywhere]">
            <h3 className="font-semibold">{a.title}</h3>
            <p className="text-sm text-gray-300">{a.body}</p>
          </div>
          <button
            className={button}
            onClick={() =>
              navigate(
                versionsPath({
                  Type: 'Episode',
                  SeriesId: a.item,
                  Id: a.episode,
                })
              )
            }
          >{t`Watch now`}</button>
          <button
            className={button}
            disabled={!online || change.isPending}
            onClick={() => change.mutate({ action: 'read', alert: a.id })}
          >{t`Mark as read`}</button>
        </article>
      ))}
    </section>
  );
}
