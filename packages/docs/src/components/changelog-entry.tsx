import { localizedPath, text, type Locale } from '@/lib/i18n';
import { createHash } from 'node:crypto';
import Link from 'next/link';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { ChevronRight } from 'lucide-react';
import {
  DocsBody,
  DocsDescription,
  DocsPage,
  DocsTitle,
} from 'fumadocs-ui/layouts/docs/page';
import { getMDXComponents } from '@/mdx-components';
import { changelogSource, formatChangelogDate } from '@/lib/source';
import { localizedAlternates, canonical, sharedOpenGraph } from '@/lib/site';

export function ChangelogEntryPage({
  slug,
  locale,
}: {
  slug: string;
  locale: Locale;
}) {
  const page = changelogSource.getPage([slug], locale);
  if (!page) notFound();

  const MDX = page.data.body;

  return (
    <DocsPage
      toc={page.data.toc}
      breadcrumb={{
        component: (
          <div className="flex items-center gap-1.5 text-sm text-fd-muted-foreground">
            <Link
              href={localizedPath('/changelog', locale)}
              className="transition-opacity hover:opacity-80"
            >
              {text(locale, 'Changelog', 'Histórico de versões')}
            </Link>
            <ChevronRight className="size-3.5 shrink-0" />
            <span className="truncate font-medium text-fd-primary">
              {page.data.title}
            </span>
          </div>
        ),
      }}
    >
      <DocsTitle>{page.data.title}</DocsTitle>
      <DocsDescription className="mb-0">
        {page.data.description}
      </DocsDescription>
      <div className="flex flex-wrap items-center gap-2 border-b pb-6 text-xs text-fd-muted-foreground">
        <span className="rounded-full border border-fd-border bg-fd-muted/50 px-2 py-0.5 font-medium">
          {page.data.version ?? slug}
        </span>
        <time dateTime={new Date(page.data.date).toISOString()}>
          {formatChangelogDate(page.data.date, locale)}
        </time>
      </div>
      <DocsBody>
        {locale === 'pt-br' && !page.path.endsWith('.pt-br.mdx') && (
          <p role="note" className="rounded-lg border p-3">
            Este artigo histórico está disponível no idioma original, em inglês.
          </p>
        )}
        <div lang={page.path.endsWith('.pt-br.mdx') ? 'pt-BR' : 'en'}>
          <MDX components={getMDXComponents()} />
        </div>
      </DocsBody>
    </DocsPage>
  );
}

export function changelogParams(locale: Locale) {
  return changelogSource.getPages(locale).map((page) => ({
    slug: page.slugs[0],
  }));
}

export function changelogEntryMetadata(slug: string, locale: Locale): Metadata {
  const page = changelogSource.getPage([slug], locale);
  if (!page) notFound();

  const { title, description, version, date } = page.data;
  const hash = createHash('sha1')
    .update(JSON.stringify([title, description, version, date]))
    .digest('hex')
    .slice(0, 8);
  const image = new URL(`og/changelog/${slug}.webp?v=${hash}`, canonical('/'))
    .href;

  return {
    title: page.data.title,
    description: page.data.description,
    alternates: localizedAlternates(page.url, locale),
    robots:
      locale === 'pt-br' && !page.path.endsWith('.pt-br.mdx')
        ? { index: false, follow: true }
        : undefined,
    openGraph: {
      ...sharedOpenGraph,
      locale: locale === 'pt-br' ? 'pt_BR' : 'en_US',
      type: 'article',
      url: canonical(localizedPath(page.url, locale)),
      title: page.data.title,
      description: page.data.description,
      publishedTime: new Date(page.data.date).toISOString(),
      images: image,
    },
    twitter: {
      card: 'summary_large_image',
      title: page.data.title,
      description: page.data.description,
      images: image,
    },
  };
}
