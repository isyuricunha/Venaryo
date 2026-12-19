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
export type Entry = { id: string; line: string; released?: number };
export function updates(old: Snapshot, groups: Map<string, Entry[]>) {
  const initialized = new Set(old.initialized);
  const oldSeen = new Set(old.seen);
  const seen = new Set(old.seen);
  const lines = new Map<string, string>();
  for (const [group, entries] of groups) {
    const known = initialized.has(group);
    for (const item of entries) {
      const recent =
        old.started !== undefined &&
        item.released !== undefined &&
        item.released > old.started;
      if ((known || recent) && !oldSeen.has(item.id) && !lines.has(item.id))
        lines.set(item.id, item.line);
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
    lines: [...new Set(lines.values())],
  };
}
export async function sendDigest(
  url: string,
  lines: string[],
  send: typeof fetch = fetch
) {
  if (!validWebhook(url)) throw Error('Invalid Discord webhook');
  if (!lines.length) return;
  const excerpt = lines.slice(0, 10);
  if (lines.length > 10)
    excerpt.push('… e mais ' + (lines.length - 10) + ' novidades.');
  const response = await send(url + '?wait=true', {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      content: '**Venaryo · Novidades**\n' + excerpt.join('\n').slice(0, 1900),
      allowed_mentions: { parse: [] },
      flags: 4,
    }),
  });
  await response.body?.cancel();
  if (!response.ok) throw Error('Discord HTTP ' + response.status);
}
