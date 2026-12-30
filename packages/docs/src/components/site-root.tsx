import type { Metadata } from 'next';
import { Provider } from '@/components/provider';
import { SITE_URL, sharedOpenGraph } from '@/lib/site';
import '@/app/global.css';
import { text, type Locale } from '@/lib/i18n';

const DESCRIPTION =
  'Self-host Venaryo and connect your catalogs, sources, and player.';

export function siteMetadata(locale: Locale): Metadata {
  return {
    metadataBase: new URL(SITE_URL),
    title: {
      template: '%s | Venaryo',
      default: 'Venaryo',
    },
    description: text(
      locale,
      DESCRIPTION,
      'Hospede seu próprio Venaryo e conecte seus catálogos, fontes e player.'
    ),
    openGraph: {
      ...sharedOpenGraph,
      locale: locale === 'pt-br' ? 'pt_BR' : 'en_US',
      type: 'website',
      url: SITE_URL,
      title: {
        template: '%s | Venaryo',
        default: 'Venaryo',
      },
      description: text(
        locale,
        DESCRIPTION,
        'Hospede seu próprio Venaryo e conecte seus catálogos, fontes e player.'
      ),
    },
  };
}

export function SiteRoot({
  children,
  locale,
}: {
  children: React.ReactNode;
  locale: Locale;
}) {
  return (
    <html lang={locale === 'pt-br' ? 'pt-BR' : 'en'} suppressHydrationWarning>
      <body className="flex flex-col min-h-screen">
        <Provider locale={locale}>{children}</Provider>
      </body>
    </html>
  );
}
