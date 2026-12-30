'use client';
import SearchDialog from '@/components/search';
import { localizedPath, translations, type Locale } from '@/lib/i18n';
import { i18nProvider } from 'fumadocs-ui/i18n';
import { RootProvider } from 'fumadocs-ui/provider/next';
import { usePathname, useRouter } from 'next/navigation';
import { type ReactNode } from 'react';

export function Provider({
  children,
  locale = 'en',
}: {
  children: ReactNode;
  locale?: Locale;
}) {
  const pathname = usePathname();
  const router = useRouter();
  return (
    <RootProvider
      search={{ SearchDialog }}
      i18n={{
        ...i18nProvider(translations, locale),
        onLocaleChange: (value) => {
          if (value !== 'en' && value !== 'pt-br') return;
          router.push(
            localizedPath(pathname, value) +
              window.location.search +
              window.location.hash
          );
        },
      }}
    >
      {children}
    </RootProvider>
  );
}
