import { translate } from '@vitalets/google-translate-api';
import { z } from 'zod';

export const translationOptions = z.object({
  revision: z.string().regex(/^[a-f0-9]{64}$/),
  language: z.enum([
    'ar',
    'ca',
    'de',
    'el',
    'en',
    'es',
    'fi',
    'fr',
    'he',
    'id',
    'it',
    'ms',
    'no',
    'nl',
    'pl',
    'pt',
    'ro',
    'ru',
    'sl',
    'sv',
    'tr',
    'zh-CN',
  ]),
  preview: z.boolean(),
});

type Options = z.infer<typeof translationOptions>;
type Store = {
  get(key: string): Promise<string | undefined>;
  set(key: string, value: string, ttl: number): Promise<unknown>;
};

// Avoid splitting in the middle of a word or surrogate pair when the provider
// needs multiple requests for a long review.
export function chunks(text: string) {
  const result: string[] = [];
  while (text.length > 4000) {
    let end = text.lastIndexOf('\n', 3999);
    if (end < 2000) end = text.lastIndexOf(' ', 3999);
    if (end < 2000) end = /[\uD800-\uDBFF]/.test(text[3999]!) ? 3999 : 4000;
    result.push(text.slice(0, end));
    text = text.slice(end);
  }
  result.push(text);
  return result;
}

async function google(text: string, to: string) {
  const { text: translated, raw } = await translate(text, {
    to,
    fetchOptions: { timeout: 6000, size: 1024 * 1024, redirect: 'error' },
  });
  if (!translated.trim()) throw new Error('No translation');
  return raw.src === to ? text : translated;
}

export function reviewTranslator(store: Store, provide = google) {
  const pending = new Map<string, Promise<string>>();
  const queue: Array<() => void> = [];
  let active = 0;
  let pausedUntil = 0;
  async function run(text: string, to: string, key: string) {
    if (active >= 2) await new Promise<void>((resolve) => queue.push(resolve));
    else active++;
    try {
      const parts = [];
      for (const chunk of chunks(text)) {
        if (Date.now() < pausedUntil)
          throw new Error('Translator cooling down');
        parts.push(await provide(chunk, to));
      }
      const result = parts.join('\n');
      await store.set(key, result, 86400).catch(() => undefined);
      return result;
    } catch (error) {
      if ((error as { status?: number })?.status === 429)
        pausedUntil = Date.now() + 60000;
      throw error;
    } finally {
      const next = queue.shift();
      if (next) next();
      else active--;
    }
  }
  return async (text: string, { revision, language, preview }: Options) => {
    const short = preview && text.length > 450;
    const key = [revision, language, short ? 'short' : 'full'].join(':');
    const cached = await store.get(key).catch(() => undefined);
    if (cached) return cached;
    const current = pending.get(key);
    if (current) return current;
    if (pending.size >= 12 || (!short && text.length > 24000))
      throw new Error('Translation limit');
    const input = short ? Array.from(text).slice(0, 450).join('') : text;
    const result = run(input, language, key).finally(() => pending.delete(key));
    pending.set(key, result);
    return result;
  };
}
