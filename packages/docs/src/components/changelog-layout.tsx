import { localizedPath, text, type Locale } from '@/lib/i18n';
import type * as PageTree from 'fumadocs-core/page-tree';
import { DocsLayout } from 'fumadocs-ui/layouts/docs';
import { FaBook } from 'react-icons/fa';
import { getChangelogEntries } from '@/lib/source';
import { baseOptions, sidebarLinks } from '@/lib/layout.shared';
import { RELEASE_PRODUCTS, releaseSectionUrl } from '@/lib/changelog-releases';

export function ChangelogLayout({
  children,
  locale,
}: {
  children: React.ReactNode;
  locale: Locale;
}) {
  return (
    <DocsLayout
      tree={changelogTree(locale)}
      {...baseOptions(locale)}
      links={sidebarLinks(
        {
          type: 'main',
          text: text(locale, 'Documentation', 'Documentação'),
          url: localizedPath('/getting-started', locale),
          icon: <FaBook />,
        },
        locale
      )}
    >
      {children}
    </DocsLayout>
  );
}

function changelogTree(locale: Locale): PageTree.Root {
  return {
    name: text(locale, 'Changelog', 'Histórico de versões'),
    children: [
      {
        type: 'page',
        url: localizedPath('/changelog', locale),
        name: text(
          locale,
          'Latest stable releases',
          'Últimas versões estáveis'
        ),
      },
      ...RELEASE_PRODUCTS.map((product) => ({
        type: 'page' as const,
        url: localizedPath(releaseSectionUrl(product.anchor), locale),
        name: product.title,
      })),
      ...getChangelogEntries(locale).map((entry) => ({
        type: 'page' as const,
        url: localizedPath(entry.url, locale),
        name: (
          <span className="flex flex-col gap-0.5">
            <span className="font-medium">
              {entry.data.version
                ? `v${entry.data.version}`
                : entry.slugs.at(-1)}
            </span>
            <span className="text-xs opacity-70">{entry.data.title}</span>
          </span>
        ),
      })),
    ],
  };
}
