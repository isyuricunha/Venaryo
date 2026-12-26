import { assetPath } from './docs-path';

const origin = new URL(
  process.env.VENARYO_DOCS_ORIGIN || 'http://localhost:3000'
).origin;

/** Absolute URL of this site, including its deployment prefix. */
export const SITE_URL = new URL(assetPath('/'), origin).href.replace(/\/$/, '');

export function canonical(path: string): string {
  return new URL(assetPath(path.endsWith('/') ? path : path + '/'), origin)
    .href;
}

export const sharedOpenGraph = {
  type: 'website',
  siteName: 'Venaryo',
  locale: 'en_US',
  images: SITE_URL + '/og/site.webp?v=2',
} as const;
