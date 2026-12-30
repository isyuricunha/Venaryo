import type { MetadataRoute } from 'next';
import { getChangelogEntries, source } from '@/lib/source';
import { localizedPath } from '@/lib/i18n';
import { canonical } from '@/lib/site';

export const dynamic = 'force-static';

export default function sitemap(): MetadataRoute.Sitemap {
  return [
    { url: canonical('/'), changeFrequency: 'weekly', priority: 1 },
    { url: canonical('/download'), changeFrequency: 'weekly', priority: 0.9 },
    { url: canonical('/changelog'), changeFrequency: 'weekly', priority: 0.8 },
    { url: canonical('/terms'), changeFrequency: 'yearly', priority: 0.3 },
    { url: canonical('/privacy'), changeFrequency: 'yearly', priority: 0.3 },
    ...['/', '/download', '/changelog', '/terms', '/privacy'].map((path) => ({
      url: canonical(localizedPath(path, 'pt-br')),
      changeFrequency: 'weekly' as const,
      priority: 0.8,
    })),
    ...source
      .getPages('pt-br')
      .filter(
        (page) =>
          page.path.endsWith('.pt-br.mdx') &&
          page.data.translationIncomplete !== true
      )
      .map((page) => ({
        url: canonical(page.url),
        changeFrequency: 'weekly' as const,
        priority: 0.8,
      })),
    ...source.getPages().map((page) => ({
      url: canonical(page.url),
      changeFrequency: 'weekly' as const,
      priority: 0.8,
    })),
    ...getChangelogEntries('pt-br')
      .filter((entry) => entry.path.endsWith('.pt-br.mdx'))
      .map((entry) => ({
        url: canonical(entry.url),
        lastModified: new Date(entry.data.date),
        changeFrequency: 'yearly' as const,
        priority: 0.5,
      })),
    ...getChangelogEntries().map((entry) => ({
      url: canonical(entry.url),
      lastModified: new Date(entry.data.date),
      changeFrequency: 'yearly' as const,
      priority: 0.5,
    })),
  ];
}
