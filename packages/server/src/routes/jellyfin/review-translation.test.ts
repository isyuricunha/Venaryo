import { it, expect, vi } from 'vitest';
import {
  chunks,
  reviewTranslator,
  translationOptions,
} from './review-translation.js';

const opts = translationOptions.parse({
  revision: 'a'.repeat(64),
  language: 'pt',
  preview: true,
});
const store = () => ({
  get: vi.fn(async (_key: string): Promise<string | undefined> => undefined),
  set: vi.fn(async () => {}),
});
it('bounds translation chunks without losing text or splitting emoji', () => {
  const text = 'a'.repeat(3999) + '🌊' + ' word'.repeat(1500);
  const parts = chunks(text);
  expect(parts.join('')).toBe(text);
  expect(parts.every((p) => p.length <= 4000 && p.isWellFormed())).toBe(true);
});
it('sends only a preview, deduplicates requests and separates full translations', async () => {
  const cache = store();
  const provider = vi.fn(async (text: string) => text);
  const translate = reviewTranslator(cache, provider);
  const text = 'a'.repeat(900);
  const [one, two] = await Promise.all([
    translate(text, opts),
    translate(text, opts),
  ]);
  expect(one.length).toBe(450);
  expect(two).toBe(one);
  expect(provider).toHaveBeenCalledTimes(1);
  expect(await translate(text, { ...opts, preview: false })).toBe(text);
  expect(provider).toHaveBeenCalledTimes(2);
  cache.get.mockResolvedValue('saved');
  expect(await translate(text, opts)).toBe('saved');
  expect(provider).toHaveBeenCalledTimes(2);
});
it('pauses requests on 429 and never caches failures', async () => {
  const cache = store();
  const provider = vi.fn(async () => {
    throw { status: 429 };
  });
  const translate = reviewTranslator(cache, provider);
  await expect(translate('abc', opts)).rejects.toMatchObject({ status: 429 });
  await expect(translate('abc', opts)).rejects.toThrow('cooling down');
  expect(provider).toHaveBeenCalledTimes(1);
  expect(cache.set).not.toHaveBeenCalled();
});
it('limits shared translation concurrency', async () => {
  let active = 0,
    peak = 0;
  const translate = reviewTranslator(store(), async (text) => {
    peak = Math.max(peak, ++active);
    await new Promise((resolve) => setTimeout(resolve, 5));
    active--;
    return text;
  });
  await Promise.all(
    [1, 2, 3, 4].map((i) =>
      translate(String(i), { ...opts, revision: String(i).repeat(64) })
    )
  );
  expect(peak).toBe(2);
});
