import { buildEmbeds, type Card } from './catalog-embeds.js';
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
};
export type Entry = {
  id: string;
  line: string;
  released?: number;
  card?: () => Card;
};
export function updates(old: Snapshot, groups: Map<string, Entry[]>) {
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
      if ((known || recent) && !oldSeen.has(item.id) && !lines.has(item.id))
        lines.set(item.id, item);
      seen.delete(item.id);
      seen.add(item.id);
    }
    initialized.delete(group);
    initialized.add(group);
  }
  return {
    state: {
      ...old,
      seen: [...seen].slice(-10000),
      initialized: [...initialized].slice(-3000),
    },
    entries: [...lines.values()],
    lines: [...new Set([...lines.values()].map((x) => x.line))],
  };
}
export async function sendDigest(
  url: string,
  lines: (string | Entry)[],
  send: typeof fetch = fetch,
  recap = false
) {
  if (!validWebhook(url)) throw Error('Invalid Discord webhook');
  if (!lines.length) return;
  const embeds = buildEmbeds(
    lines.map((entry): Card =>
      typeof entry === 'string'
        ? { category: 'Filmes', title: entry }
        : (entry.card?.() ?? { category: 'Séries', title: entry.line })
    ),
    recap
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
  if (!response.bodyUsed) await response.body?.cancel();
  if (!response.ok) throw Error('Discord HTTP ' + response.status);
  return { confirmed: !!receipt?.id, embeds: receipt?.embeds?.length ?? 0 };
}
