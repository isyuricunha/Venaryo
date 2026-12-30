import { localizedPath, text, type Locale } from '@/lib/i18n';
import { source } from '@/lib/source';
import { DocsLayout } from 'fumadocs-ui/layouts/docs';
import { FaRegNewspaper } from 'react-icons/fa';
import { baseOptions, sidebarLinks } from '@/lib/layout.shared';

export function DocumentationLayout({
  children,
  locale,
}: {
  children: React.ReactNode;
  locale: Locale;
}) {
  return (
    <DocsLayout
      tree={source.getPageTree(locale)}
      {...baseOptions(locale)}
      links={sidebarLinks(
        {
          type: 'main',
          text: text(locale, 'Changelog', 'Histórico de versões'),
          url: localizedPath('/changelog', locale),
          icon: <FaRegNewspaper />,
        },
        locale
      )}
    >
      {children}
    </DocsLayout>
  );
}
