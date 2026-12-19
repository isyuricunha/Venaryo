// Capture before the hash router starts. Keep the result only until the
// session effect runs, never in history or persistent storage.
type DiscordReturn = { token: string; alias?: string } | { error: string };

function capture(): DiscordReturn | undefined {
  const { hash, pathname, search } = window.location;
  const match = /^#discord-(token|error)(?:=(.*))?$/.exec(hash);
  if (!match) return;
  window.history.replaceState(window.history.state, '', pathname + search);
  if (match[1] === 'error') return { error: match[2] || 'unavailable' };
  const fields = new URLSearchParams(hash.slice(1));
  const token = fields.get('discord-token');
  const alias = fields.get('from') ?? '';
  if (token)
    return { token, alias: /^[a-zA-Z0-9_-]+$/.test(alias) ? alias : undefined };
  return { error: 'session' };
}

let pending = capture();

export function takeDiscordReturn(): DiscordReturn | undefined {
  const result = pending;
  pending = undefined;
  return result;
}
