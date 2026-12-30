import { i18n } from './i18n';
import { changelog, docs } from 'fumadocs-mdx:collections/server';
import { type InferPageType, loader } from 'fumadocs-core/source';
import { toFumadocsSource } from 'fumadocs-mdx/runtime/server';

// See https://fumadocs.dev/docs/headless/source-api for more info
export const source = loader({
  baseUrl: '/',
  i18n,
  source: docs.toFumadocsSource(),
  plugins: [],
});

export const changelogSource = loader({
  baseUrl: '/changelog',
  i18n,
  source: toFumadocsSource(changelog, []),
});

export type ChangelogEntry = InferPageType<typeof changelogSource>;

/** Entries newest first. Drafts are only listed outside production builds. */
export function getChangelogEntries(
  locale: 'en' | 'pt-br' = 'en'
): ChangelogEntry[] {
  return changelogSource
    .getPages(locale)
    .filter(
      (page) => !page.data.draft || process.env.NODE_ENV === 'development'
    )
    .sort(
      (a, b) =>
        new Date(b.data.date).getTime() - new Date(a.data.date).getTime()
    );
}

export function formatChangelogDate(
  date: string | Date,
  locale: 'en' | 'pt-br' = 'en'
): string {
  return new Date(date).toLocaleDateString(
    locale === 'pt-br' ? 'pt-BR' : 'en-GB',
    {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    }
  );
}

export function getPageImage(page: InferPageType<typeof source>) {
  const segments = [...page.slugs, 'image.webp'];

  return {
    segments,
    url: `${page.locale === 'pt-br' ? '/pt-br' : ''}/og/${segments.join('/')}`,
  };
}

export async function getLLMText(page: InferPageType<typeof source>) {
  const processed = await page.data.getText('processed');

  return `# ${page.data.title}

${processed}`;
}
