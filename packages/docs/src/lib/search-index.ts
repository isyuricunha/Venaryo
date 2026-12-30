import { localizedPath, text, type Locale } from '@/lib/i18n';
import { getChangelogEntries, source } from '@/lib/source';
import { findPath } from 'fumadocs-core/page-tree';
import {
  createSearchAPI,
  type AdvancedIndex,
} from 'fumadocs-core/search/server';

export function searchIndex(locale: Locale) { return createSearchAPI('advanced', {
  // https://docs.orama.com/docs/orama-js/supported-languages
  language: locale === 'pt-br' ? 'portuguese' : 'english',
  indexes: [
    ...source.getPages(locale).map(
      (page): AdvancedIndex => ({
        id: page.url,
        title: page.data.title,
        description: page.data.description,
        url: page.url,
        breadcrumbs: docsBreadcrumbs(page.url, locale),
        structuredData: page.data.structuredData,
      })
    ),
    ...getChangelogEntries().map(
      (page): AdvancedIndex => ({
        id: page.url,
        title: page.data.version
          ? `${page.data.title} (v${page.data.version})`
          : page.data.title,
        description: page.data.description,
        url: localizedPath(page.url, locale),
        breadcrumbs: [text(locale,'Changelog','Histórico de versões')],
        structuredData: page.data.structuredData,
      })
    ),
  ],
}); }

function docsBreadcrumbs(url: string, locale: Locale): string[] | undefined {
  const tree = source.getPageTree(locale);
  const path = findPath(
    tree.children,
    (node) => node.type === 'page' && node.url === url
  );
  if (!path) return undefined;

  path.pop(); // the page itself
  return [tree.name, ...path.map((node) => node.name)].filter(
    (name): name is string => typeof name === 'string' && name.length > 0
  );
}
