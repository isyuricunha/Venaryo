import {
  config,
  defaultVideoIdOf,
  providerIdsFrom,
  providerIdsFor,
  isNoticeProviderId,
  noticeProviders,
  type NoticeTarget,
  UserRepository,
  type MetaPreview,
} from '@aiostreams/core';
import { warmTitle } from './cache-warm-plan.js';

function normalize(value: string) {
  return value
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

interface Entry {
  scope: string;
  alias: string;
  expires: number;
  bytes: number;
  text: string;
  title: MetaPreview;
}

/** Only small display fields from opted-in shelves. No user searches, streams,
 * watch history, addon settings or complete catalog responses are indexed. */
export class SearchIndex {
  private entries = new Map<string, Entry>();
  private bytes = 0;

  stats() {
    return { indexedTitles: this.entries.size, indexBytes: this.bytes };
  }

  trim(max: number) {
    while (this.bytes > max && this.entries.size) {
      const [key, entry] = this.entries.entries().next().value!;
      this.bytes -= entry.bytes;
      this.entries.delete(key);
    }
  }

  add(
    alias: string,
    scope: string,
    items: readonly MetaPreview[],
    max: number,
    expires: number
  ) {
    this.trim(max);
    if (!max) return;
    for (const item of items.slice(0, 500)) {
      if (
        !warmTitle(item) ||
        !item.name ||
        item.collection ||
        defaultVideoIdOf(item)
      )
        continue;
      const title: MetaPreview = {
        type: item.type,
        id: item.id,
        name: item.name.slice(0, 256),
        poster:
          item.poster && item.poster.length <= 2048 ? item.poster : undefined,
        releaseInfo: String(item.releaseInfo ?? '').slice(0, 16),
      };
      // Keep the same public identity hints on provisional and final cards.
      // Never retain arbitrary addon fields or URLs from a provider map.
      const ids: Record<string, string> = {};
      for (const [provider, value] of Object.entries(providerIdsFrom(item))) {
        if (!/^(?:tt)?[0-9]{1,18}$/.test(value)) continue;
        ids[provider === 'MyAnimeList' ? 'mal' : provider.toLowerCase()] =
          value;
      }
      if (Object.keys(ids).length) title.ids = ids;
      const original =
        typeof item.originalTitle === 'string'
          ? item.originalTitle.slice(0, 256)
          : '';
      const text = normalize(
        [title.name, original, title.releaseInfo].join(' ')
      );
      const key = JSON.stringify([scope, title.type, title.id]);
      const bytes =
        512 + 2 * (key.length + text.length + JSON.stringify(title).length);
      if (bytes > max) continue;
      const old = this.entries.get(key);
      if (old) {
        this.entries.delete(key);
        this.bytes -= old.bytes;
      }
      this.entries.set(key, { alias, scope, expires, text, title, bytes });
      this.bytes += bytes;
      this.trim(max);
    }
  }

  /** The admin picker uses only opted-in shelf metadata. It never fetches a
   * provider, enumerates accounts or exposes their credentials/watch data. */
  noticeTargets(term: string, aliases: readonly string[], now = Date.now()) {
    const words = normalize(term).split(' ').filter(Boolean).slice(0, 12);
    if (!words.length || term.trim().length < 2 || term.length > 128) return [];
    const matches: (NoticeTarget & { year?: number })[] = [];
    const seen = new Set<string>();
    for (const entry of this.entries.values()) {
      if (
        entry.expires <= now ||
        !aliases.includes(entry.alias) ||
        !words.every(
          (word) =>
            entry.text.startsWith(word) || entry.text.includes(' ' + word)
        )
      )
        continue;
      const meta = entry.title;
      // Some "anime" shelves contain both films and series without a type
      // discriminator. Do not suggest a guessed kind: use the typed ID fallback.
      if ((meta.type !== 'movie' && meta.type !== 'series') || !meta.name)
        continue;
      const ids = { ...providerIdsFor(meta), ...providerIdsFrom(meta) };
      for (const provider of noticeProviders) {
        const value = Object.entries(ids).find(
          ([key]) =>
            (key.toLowerCase() === 'myanimelist'
              ? 'mal'
              : key.toLowerCase()) === provider
        )?.[1];
        if (!value || !isNoticeProviderId(provider, value)) continue;
        const key = [meta.type, provider, value].join(':');
        if (!seen.has(key)) {
          const year = String(meta.releaseInfo ?? '').match(
            /\b(18[0-9]{2}|19[0-9]{2}|20[0-9]{2})\b/
          );
          const label = meta.name.trim().slice(0, 180);
          if (label) {
            matches.push({
              kind: meta.type,
              provider,
              id: value,
              label,
              ...(year ? { year: Number(year[1]) } : {}),
            });
            seen.add(key);
          }
        }
        break;
      }
      if (matches.length >= 25) break;
    }
    return matches;
  }

  find(
    scope: string,
    term: string,
    aliases: readonly string[],
    max: number,
    now = Date.now()
  ) {
    this.trim(max);
    const query = normalize(term.slice(0, 128));
    if (query.length < 2 || term.length > 128) return [];
    const words = query.split(' ').slice(0, 12);
    const matches: MetaPreview[] = [];
    // Reads must not rotate the capped result window. Refreshes control
    // eviction order independently of what a user happens to search for.
    for (const [key, entry] of this.entries) {
      if (entry.expires <= now || !aliases.includes(entry.alias)) {
        this.bytes -= entry.bytes;
        this.entries.delete(key);
        continue;
      }
      if (
        entry.scope !== scope ||
        !words.every(
          (word) =>
            entry.text.startsWith(word) || entry.text.includes(' ' + word)
        )
      )
        continue;
      matches.push(entry.title);
      if (matches.length === 96) break;
    }
    return matches;
  }
}

// Saving a parent does not rotate its children's revisions. Bind provisional
// results to both and fail open to the regular search if the parent disappears.
export async function searchIndexScope(
  scope: string,
  parentUuid?: string,
  knownRevision?: string | null
) {
  if (!parentUuid) return scope;
  const revision =
    knownRevision ??
    (await UserRepository.getConfigRevision(parentUuid).catch(() => null));
  return revision ? JSON.stringify([scope, parentUuid, revision]) : undefined;
}

export const titleIndex = new SearchIndex();
export function indexBudget() {
  const warm = config.resources.warm;
  const budget =
    warm.enabled && warm.profile !== 'normal' && warm.aliases.length
      ? warm.indexMiB * 1024 ** 2
      : 0;
  titleIndex.trim(budget);
  return budget;
}
