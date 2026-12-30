import { localizedPath, type Locale } from '@/lib/i18n';
import { getPageImage, source } from '@/lib/source';
import { assetPath } from '@/lib/docs-path';
import { canonical, localizedAlternates, sharedOpenGraph } from '@/lib/site';
import {
  DocsBody,
  DocsDescription,
  DocsPage,
  DocsTitle,
} from 'fumadocs-ui/layouts/docs/page';
import { notFound } from 'next/navigation';
import { getMDXComponents } from '@/mdx-components';
import type { Metadata } from 'next';
import defaultMdxComponents, { createRelativeLink } from 'fumadocs-ui/mdx';
import type { ComponentProps } from 'react';
import { LLMCopyButton, ViewOptions } from '@/components/ai/page-actions';
import { gitConfig } from '@/lib/layout.shared';

export async function Document({
  slug,
  locale,
}: {
  slug: string[];
  locale: Locale;
}) {
  const page = source.getPage(slug, locale);
  if (!page) notFound();

  const MDX = page.data.body;
  const translated = locale === 'en' || page.path.endsWith('.pt-br.mdx');
  const partial =
    locale === 'pt-br' && page.data.translationIncomplete === true;
  const relativeLink = createRelativeLink(source, page);
  function localHref(href: string | undefined) {
    // Localize document and index routes, but never static assets, API paths
    // or absolute external links.
    if (
      href &&
      /^\/(?:$|getting-started(?:[\/#?]|$)|apps(?:[\/#?]|$)|configuration(?:[\/#?]|$)|reference(?:[\/#?]|$)|guides(?:[\/#?]|$)|credits(?:[\/#?]|$)|troubleshooting(?:[\/#?]|$)|download(?:[\/#?]|$)|changelog(?:[\/#?]|$)|privacy(?:[\/#?]|$)|terms(?:[\/#?]|$))/.test(
        href
      )
    )
      return localizedPath(href, locale);
    return href;
  }
  const RelativeLink = relativeLink;
  function LocalizedLink(
    props: ComponentProps<NonNullable<typeof defaultMdxComponents.a>>
  ) {
    return <RelativeLink {...props} href={localHref(props.href)} />;
  }
  const markdownUrl = assetPath(
    localizedPath(`/llms.mdx/${[...page.slugs, 'index.mdx'].join('/')}`, locale)
  );

  return (
    <DocsPage toc={page.data.toc} full={page.data.full}>
      <DocsTitle>{page.data.title}</DocsTitle>
      <DocsDescription className="mb-0">
        {page.data.description}
      </DocsDescription>
      <div className="flex flex-row gap-2 items-center border-b pb-6">
        <LLMCopyButton markdownUrl={markdownUrl} locale={locale} />
        <ViewOptions
          markdownUrl={markdownUrl}
          locale={locale}
          githubUrl={`https://github.com/${gitConfig.user}/${gitConfig.repo}/blob/${gitConfig.branch}/packages/docs/content/docs/${page.path}`}
        />
      </div>
      <DocsBody>
        {partial && (
          <p role="note" className="rounded-lg border p-3">
            Esta tradução está em andamento. Trechos ainda não traduzidos
            aparecem no idioma original.
          </p>
        )}
        {!translated && (
          <p role="note" className="rounded-lg border p-3">
            A tradução desta página ainda não está disponível. O texto original
            em inglês está abaixo.
          </p>
        )}
        <div lang={translated ? (locale === 'pt-br' ? 'pt-BR' : 'en') : 'en'}>
          <MDX
            components={getMDXComponents({
              // this allows you to link to other pages with relative file paths
              a: LocalizedLink,
            })}
          />
        </div>
      </DocsBody>
    </DocsPage>
  );
}

export function documentParams(locale: Locale) {
  return source.getPages(locale).map((page) => ({ slug: page.slugs }));
}

export async function documentMetadata(
  slug: string[],
  locale: Locale
): Promise<Metadata> {
  const page = source.getPage(slug, locale);
  if (!page) notFound();
  const translated = locale === 'en' || page.path.endsWith('.pt-br.mdx');
  const partial =
    locale === 'pt-br' && page.data.translationIncomplete === true;
  return {
    title: page.data.title,
    description: page.data.description,
    alternates: localizedAlternates(page.url, locale),
    robots: translated && !partial ? undefined : { index: false, follow: true },
    openGraph: {
      ...sharedOpenGraph,
      locale: locale === 'pt-br' ? 'pt_BR' : 'en_US',
      url: canonical(page.url),
      images: new URL(getPageImage(page).url.slice(1), canonical('/')).href,
    },
  };
}
