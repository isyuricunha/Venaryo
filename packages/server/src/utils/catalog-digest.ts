import {
  buildEmbeds,
  type Card,
  type DigestAudience,
} from './catalog-embeds.js';
import { createHash } from 'node:crypto';
export const validWebhook = (url: string) =>
  /^https:\/\/discord\.com\/api\/webhooks\/[0-9]{16,22}\/[A-Za-z0-9_-]{30,180}$/.test(
    url
  );
export const hash = (text: string) =>
  createHash('sha256').update(text).digest('hex');
export type Snapshot = {
  scope: string;
  seen: string[];
  initialized: string[];
  started?: number;
  checked?: Record<string, number>;
  delivered?: number;
  acknowledged?: Record<string, string[]>;
};
export type Entry = {
  id: string;
  line: string;
  released?: number;
  card?: () => Card;
  show?: string;
  episode?: number;
  aliases?: string[];
};
export function webhookList(value: string) {
  const urls = [...new Set(value.split('\n').map((url) => url.trim()))];
  if (urls.length > 10 || !urls.every(validWebhook))
    throw Error('Invalid Discord webhook list');
  return urls;
}
export function selectReleases(entries: Entry[], now: number) {
  const episodes = new Set(
    entries
      .filter(
        (e) =>
          e.episode &&
          e.released !== undefined &&
          e.released > now - 86400000 &&
          e.released <= now
      )
      .map((e) => e.show)
  );
  const used = new Set<string>();
  return entries.filter((e) => {
    // A catalog refresh is not a premiere or an air date.
    if (
      e.show &&
      (e.released === undefined ||
        !(e.released > now - 86400000 && e.released <= now) ||
        (!e.episode && episodes.has(e.show)))
    )
      return false;
    const keys = [e.id, ...(e.aliases ?? [])];
    if (keys.some((key) => used.has(key))) return false;
    for (const key of keys) used.add(key);
    return true;
  });
}
export function updates(
  old: Snapshot,
  groups: Map<string, Entry[]>,
  now = Date.now()
) {
  const initialized = new Set(old.initialized);
  const oldSeen = new Set(old.seen);
  const seen = new Set(old.seen);
  const lines = new Map<string, Entry>();
  for (const [group, entries] of groups) {
    const known = initialized.has(group);
    for (const item of entries) {
      const recent =
        old.started !== undefined &&
        item.released !== undefined &&
        item.released > old.started;
      const keys = [item.id, ...(item.aliases ?? [])];
      if (
        (known || recent) &&
        !keys.some((key) => oldSeen.has(key)) &&
        !(item.show && !item.episode && oldSeen.has(item.show)) &&
        !lines.has(item.id)
      )
        lines.set(item.id, item);
      for (const key of keys) {
        seen.delete(key);
        seen.add(key);
      }
      if (
        item.show &&
        item.episode &&
        item.released !== undefined &&
        item.released > now - 86400000 &&
        item.released <= now
      )
        seen.add(item.show);
    }
    initialized.delete(group);
    initialized.add(group);
  }
  const entries = selectReleases([...lines.values()], now);
  return {
    state: {
      ...old,
      seen: [...seen].slice(-10000),
      initialized: [...initialized].slice(-3000),
    },
    entries,
    lines: [...new Set(entries.map((x) => x.line))],
  };
}
export class DiscordHttpError extends Error {
  constructor(
    readonly status: number,
    readonly retryAfterMs: number,
    readonly global = false
  ) {
    super('Discord HTTP ' + status);
  }
}

export async function sendDigest(
  url: string,
  lines: (string | Entry)[],
  send: typeof fetch = fetch,
  recap = false,
  audience: DigestAudience = 'catalog',
  observeReceipt?: (confirmed: boolean) => void
) {
  if (!validWebhook(url)) throw Error('Invalid Discord webhook');
  if (!lines.length) return;
  const embeds = buildEmbeds(
    lines.map((entry): Card =>
      typeof entry === 'string'
        ? { category: 'Filmes', title: entry }
        : (entry.card?.() ?? { category: 'Séries', title: entry.line })
    ),
    recap,
    undefined,
    audience
  );
  const response = await send(url + '?wait=true', {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      embeds,
      allowed_mentions: { parse: [] },
    }),
  });
  const receipt =
    response.ok && response.status === 200
      ? ((await response.json()) as { id?: string; embeds?: unknown[] })
      : null;
  if (!response.ok) {
    // Discord documents both Retry-After and a JSON rate-limit response. Never
    // include the provider message, destination, or body in errors/logs.
    const rate =
      response.status === 429 &&
      response.headers.get('content-type')?.startsWith('application/json')
        ? ((await response.json().catch(() => null)) as {
            retry_after?: number;
            global?: boolean;
          } | null)
        : null;
    if (!response.bodyUsed) await response.body?.cancel();
    const retry = response.headers.get('retry-after');
    const delay =
      retry && !Number.isFinite(Number(retry))
        ? Date.parse(retry) - Date.now()
        : Number(retry) * 1000;
    throw new DiscordHttpError(
      response.status,
      Math.min(
        Number.MAX_SAFE_INTEGER - Date.now(),
        Math.ceil(
          Math.max(
            0,
            Number.isFinite(delay) ? delay : 0,
            typeof rate?.retry_after === 'number' &&
              Number.isFinite(rate.retry_after)
              ? rate.retry_after * 1000
              : 0
          )
        )
      ),
      response.headers.get('x-ratelimit-scope') === 'global' ||
        response.headers.get('x-ratelimit-global') === 'true' ||
        rate?.global === true
    );
  }
  if (!response.bodyUsed) await response.body?.cancel();
  // The observer never stores the receipt ID or provider body. Preserve the
  // existing delivery contract while requiring actual string evidence for history.
  observeReceipt?.(typeof receipt?.id === 'string' && receipt.id.length > 0);
  return { confirmed: !!receipt?.id, embeds: receipt?.embeds?.length ?? 0 };
}
