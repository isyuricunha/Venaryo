import Link from 'next/link';
import type { Metadata } from 'next';
import {
  DocsDescription,
  DocsPage,
  DocsTitle,
} from 'fumadocs-ui/layouts/docs/page';
import { Card, Cards } from 'fumadocs-ui/components/card';
import { formatChangelogDate, getChangelogEntries } from '@/lib/source';
import { canonical, sharedOpenGraph } from '@/lib/site';
import { assetPath } from '@/lib/docs-path';
import { getReleaseGroups } from '@/lib/changelog-releases';
import releaseSnapshot from '@/lib/releases.generated.json';
import { ReleaseHistory } from '@/components/release-history';

export const metadata: Metadata = {
  title: 'Changelog',
  description:
    'Stable Venaryo Server, Desktop, Android and TV releases and their release history.',
  alternates: { canonical: canonical('/changelog') },
  openGraph: { ...sharedOpenGraph, url: canonical('/changelog') },
};

export default function ChangelogIndex() {
  const entries = getChangelogEntries();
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
      serverArticles[version] = assetPath(entry.url);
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
      <DocsTitle>Venaryo releases</DocsTitle>
      <DocsDescription className="mb-0">
        For the full server and app history, open{' '}
        <Link
          href="https://github.com/isyuricunha/Venaryo/releases"
          className="underline"
        >
          Venaryo releases on GitHub
        </Link>
        . To install a client, choose its{' '}
        <Link href="/download" className="underline">
          stable download
        </Link>
        . The{' '}
        <a href="https://aiostreams.org/changelog" className="underline">
          original AIOStreams changelog
        </a>{' '}
        belongs to the upstream project.
      </DocsDescription>

      <ReleaseHistory groups={groups} serverArticles={serverArticles} />

      {archive.length > 0 ? (
        <section aria-labelledby="local-release-archive" className="mt-8">
          <h2 id="local-release-archive" className="mb-3 text-xl font-semibold">
            Local release articles
          </h2>
          <Cards className="grid-cols-1">
            {archive.map((entry) => (
              <Card
                key={entry.url}
                href={entry.url}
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
                        {formatChangelogDate(entry.data.date)}
                      </time>
                      {entry.data.draft ? (
                        <span className="rounded-full border px-2 py-0.5 font-medium">
                          Draft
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
