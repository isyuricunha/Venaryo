import { localizedPath, text, type Locale } from '@/lib/i18n';
import Link from 'next/link';
import type { Metadata } from 'next';
import {
  DocsDescription,
  DocsPage,
  DocsTitle,
} from 'fumadocs-ui/layouts/docs/page';
import { Card, Cards } from 'fumadocs-ui/components/card';
import { formatChangelogDate, getChangelogEntries } from '@/lib/source';
import { localizedAlternates, canonical, sharedOpenGraph } from '@/lib/site';
import { assetPath } from '@/lib/docs-path';
import { getReleaseGroups } from '@/lib/changelog-releases';
import releaseSnapshot from '@/lib/releases.generated.json';
import { ReleaseHistory } from '@/components/release-history';

export function changelogMetadata(locale: Locale): Metadata {
  return {
    title: text(locale, 'Changelog', 'Histórico de versões'),
    description: text(
      locale,
      'Stable Venaryo Server, Desktop, Android and TV releases and their release history.',
      'Versões estáveis do Venaryo Server, Desktop, Android e TV e seu histórico.'
    ),
    alternates: localizedAlternates('/changelog', locale),
    openGraph: {
      ...sharedOpenGraph,
      locale: locale === 'pt-br' ? 'pt_BR' : 'en_US',
      url: canonical(localizedPath('/changelog', locale)),
    },
  };
}

export function ChangelogIndex({ locale }: { locale: Locale }) {
  const entries = getChangelogEntries(locale);
  const groups = getReleaseGroups(releaseSnapshot);
  const serverVersions = new Set(
    groups
      .find(({ product }) => product.id === 'server')
      ?.releases.map(({ version }) => version)
  );
  const serverArticles: Record<string, string> = {};
  const archive = entries.filter((entry) => {
    const version = entry.data.version;
    if (
      version &&
      entry.slugs[0] === `venaryo-server-${version}` &&
      serverVersions.has(version)
    ) {
      serverArticles[version] = assetPath(localizedPath(entry.url, locale));
      return false;
    }
    return true;
  });

  return (
    <DocsPage
      breadcrumb={{ enabled: false }}
      footer={{ enabled: false }}
      tableOfContent={{ enabled: false }}
    >
      <DocsTitle>
        {text(locale, 'Venaryo releases', 'Versões do Venaryo')}
      </DocsTitle>
      <DocsDescription className="mb-0">
        {text(
          locale,
          'For the full server and app history, open',
          'Para consultar o histórico completo do servidor e dos aplicativos, acesse'
        )}{' '}
        <Link
          href="https://github.com/isyuricunha/Venaryo/releases"
          className="underline"
        >
          {text(
            locale,
            'Venaryo releases on GitHub',
            'as versões do Venaryo no GitHub'
          )}
        </Link>
        {text(
          locale,
          '. To install a client, choose its',
          '. Para instalar um aplicativo, escolha o'
        )}{' '}
        <Link href={localizedPath('/download', locale)} className="underline">
          {text(locale, 'stable download', 'download estável')}
        </Link>
        {text(locale, '. The', '. O')}{' '}
        <a href="https://aiostreams.org/changelog" className="underline">
          {text(
            locale,
            'original AIOStreams changelog',
            'histórico original do AIOStreams'
          )}
        </a>{' '}
        {text(
          locale,
          'belongs to the upstream project.',
          'pertence ao projeto original.'
        )}
      </DocsDescription>

      <ReleaseHistory
        groups={groups}
        locale={locale}
        serverArticles={serverArticles}
      />

      {archive.length > 0 ? (
        <section aria-labelledby="local-release-archive" className="mt-8">
          <h2 id="local-release-archive" className="mb-3 text-xl font-semibold">
            {text(locale, 'Local release articles', 'Artigos sobre versões')}
          </h2>
          <Cards className="grid-cols-1">
            {archive.map((entry) => (
              <Card
                key={entry.url}
                href={localizedPath(entry.url, locale)}
                description={entry.data.description}
                // Card renders children below the description; the release meta
                // belongs above the title, so it rides in as part of it.
                title={
                  <span className="flex flex-col gap-2">
                    <span className="flex flex-wrap items-center gap-2 text-xs font-normal text-fd-muted-foreground">
                      <span className="rounded-full border bg-fd-muted/50 px-2 py-0.5 font-medium">
                        {entry.data.version ?? entry.slugs.at(-1)}
                      </span>
                      <time dateTime={new Date(entry.data.date).toISOString()}>
                        {formatChangelogDate(entry.data.date, locale)}
                      </time>
                      {entry.data.draft ? (
                        <span className="rounded-full border px-2 py-0.5 font-medium">
                          {text(locale, 'Draft', 'Rascunho')}
                        </span>
                      ) : null}
                    </span>
                    <span>{entry.data.title}</span>
                  </span>
                }
              />
            ))}
          </Cards>
        </section>
      ) : null}
    </DocsPage>
  );
}
