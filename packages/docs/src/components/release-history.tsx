import { text, type Locale } from '@/lib/i18n';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  RELEASE_PRODUCTS,
  type PublishedRelease,
  type ReleaseGroup,
  releaseDate,
} from '../lib/changelog-releases';

function productPlatform(locale: Locale, platform: string) {
  const names: Record<string, string> = {
    'Self-hosted server and web player': 'Servidor próprio e player web',
    'Windows, macOS and Linux': 'Windows, macOS e Linux',
    'Android phones and tablets': 'Celulares e tablets Android',
    'Android TV, LG webOS, Samsung Tizen and Roku':
      'Android TV, LG webOS, Samsung Tizen e Roku',
  };
  return locale === 'pt-br' ? (names[platform] ?? platform) : platform;
}
const RELEASES = 'https://github.com/isyuricunha/Venaryo/releases';

interface Props {
  locale?: Locale;
  groups: ReleaseGroup[];
  /** Existing detailed upgrade articles keyed by server version. */
  serverArticles?: Record<string, string>;
}

function Version({
  release,
  locale,
}: {
  release: PublishedRelease;
  locale: Locale;
}) {
  return (
    <>
      <span className="rounded-md border border-fd-border bg-fd-muted/50 px-2 py-0.5 font-mono text-sm font-semibold">
        v{release.version}
      </span>
      <time
        className="text-xs text-fd-muted-foreground"
        dateTime={release.publishedAt}
      >
        {locale === 'pt-br'
          ? new Date(release.publishedAt).toLocaleDateString('pt-BR', {
              timeZone: 'UTC',
            })
          : releaseDate(release.publishedAt)}
      </time>
    </>
  );
}

function ReleaseLink({
  release,
  locale,
}: {
  release: PublishedRelease;
  locale: Locale;
}) {
  const title = RELEASE_PRODUCTS.find(
    ({ id }) => id === release.product
  )?.title;
  return (
    <a
      className="text-sm font-medium text-fd-foreground underline decoration-fd-muted-foreground underline-offset-4 hover:text-fd-primary"
      href={release.url}
      aria-label={text(
        locale,
        `View ${title} v${release.version} on GitHub`,
        `Ver ${title} v${release.version} no GitHub`
      )}
    >
      {text(
        locale,
        `View v${release.version} on GitHub`,
        `Ver v${release.version} no GitHub`
      )}
    </a>
  );
}

const subheading = ({ children }: { children?: React.ReactNode }) => (
  <p className="font-semibold">{children}</p>
);

// Release notes are external text: raw HTML stays inert and remote images are
// never loaded. Headings must not compete with the page outline.
const NOTES_COMPONENTS: Components = {
  h1: subheading,
  h2: subheading,
  h3: subheading,
  h4: subheading,
  h5: subheading,
  h6: subheading,
  a: ({ children, href }) => (
    <a className="underline underline-offset-4" href={href}>
      {children}
    </a>
  ),
  ul: ({ children }) => (
    <ul className="list-disc space-y-1 pl-5">{children}</ul>
  ),
  ol: ({ children }) => (
    <ol className="list-decimal space-y-1 pl-5">{children}</ol>
  ),
  code: ({ children }) => (
    <code className="rounded bg-fd-muted px-1 font-mono">{children}</code>
  ),
  pre: ({ children }) => <pre className="overflow-x-auto">{children}</pre>,
  table: ({ children }) => (
    <div className="overflow-x-auto">
      <table className="[&_td]:p-1 [&_th]:p-1">{children}</table>
    </div>
  ),
};

function PublishedNotes({
  release,
  locale,
}: {
  release: PublishedRelease;
  locale: Locale;
}) {
  if (!release.notes) return null;
  const max = 12000;
  const excerpt = release.notes.slice(0, max);
  return (
    <details className="rounded-lg border border-fd-border bg-fd-card/50 p-4">
      <summary className="cursor-pointer font-medium">
        {text(
          locale,
          `Release notes for v${release.version}`,
          `Notas da versão v${release.version}`
        )}
      </summary>
      <p className="mb-3 mt-4 text-xs text-fd-muted-foreground">
        {text(
          locale,
          'Notes from the published release.',
          'Notas publicadas, no idioma original do GitHub.'
        )}
      </p>
      <div className="space-y-3 text-sm leading-relaxed [overflow-wrap:anywhere]">
        <Markdown
          remarkPlugins={[remarkGfm]}
          components={NOTES_COMPONENTS}
          disallowedElements={['img']}
        >
          {excerpt}
        </Markdown>
      </div>
      {release.notes.length > max ? (
        <p className="mt-2 text-xs text-fd-muted-foreground">
          {text(
            locale,
            'Excerpt only. See the complete release notes on GitHub.',
            'Apenas um trecho. Consulte as notas completas no GitHub.'
          )}
        </p>
      ) : null}
      <div className="mt-4">
        <ReleaseLink release={release} locale={locale} />
      </div>
    </details>
  );
}

export function ReleaseHistory({
  groups,
  serverArticles = {},
  locale = 'en',
}: Props) {
  function article(release: PublishedRelease) {
    return release.product === 'server'
      ? serverArticles[release.version]
      : undefined;
  }

  return (
    <>
      <section aria-labelledby="latest-releases" className="mt-8">
        <h2 id="latest-releases" className="mb-3 text-xl font-semibold">
          {text(locale, 'Latest stable releases', 'Últimas versões estáveis')}
        </h2>
        <p className="mb-4 text-sm text-fd-muted-foreground">
          {text(
            locale,
            'Published versions in the GitHub release index. Each product is versioned independently; the grouped TV apps share one version.',
            'Versões publicadas no índice do GitHub. Cada produto tem versionamento independente; os aplicativos agrupados de TV compartilham uma versão.'
          )}
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          {groups.map(({ product, releases }) => {
            const latest = releases[0];
            return (
              <article
                key={product.id}
                className="flex min-w-0 flex-col gap-3 rounded-xl border border-fd-border bg-fd-card p-4"
              >
                <div>
                  <h3 className="font-semibold">{product.title}</h3>
                  <p className="text-xs text-fd-muted-foreground">
                    {productPlatform(locale, product.platform)}
                  </p>
                </div>
                {latest ? (
                  <>
                    <div className="flex flex-wrap items-center gap-2">
                      <Version release={latest} locale={locale} />
                    </div>
                    <div className="mt-auto">
                      <ReleaseLink release={latest} locale={locale} />
                    </div>
                  </>
                ) : (
                  <p className="text-sm text-fd-muted-foreground">
                    {text(
                      locale,
                      'Version not available in this index.',
                      'Versão não disponível neste índice.'
                    )}{' '}
                    <a href={RELEASES} className="underline">
                      {text(
                        locale,
                        'Browse published releases',
                        'Consulte as versões publicadas'
                      )}
                    </a>
                    .
                  </p>
                )}
              </article>
            );
          })}
        </div>
      </section>

      <div className="mt-10 space-y-8">
        {groups.map(({ product, releases }) => {
          const [latest, ...older] = releases;
          const localArticle = latest && article(latest);
          return (
            <section
              key={product.id}
              id={product.anchor}
              aria-labelledby={`${product.anchor}-heading`}
              className="scroll-mt-24 border-t border-fd-border pt-5"
            >
              <h2
                id={`${product.anchor}-heading`}
                className="text-xl font-semibold"
              >
                {text(
                  locale,
                  `${product.title} history`,
                  `Histórico do ${product.title}`
                )}
              </h2>
              {!latest ? (
                <p className="mt-3 text-sm text-fd-muted-foreground">
                  {text(
                    locale,
                    'No verified releases in this index.',
                    'Nenhuma versão verificada neste índice.'
                  )}
                </p>
              ) : (
                <>
                  <div className="my-3 flex flex-wrap items-center gap-x-3 gap-y-2">
                    <Version release={latest} locale={locale} />
                    <span className="text-xs text-fd-muted-foreground">
                      {text(
                        locale,
                        'Latest in index',
                        'Mais recente no índice'
                      )}
                    </span>
                    <ReleaseLink release={latest} locale={locale} />
                  </div>
                  {localArticle ? (
                    <p className="mb-3 text-sm">
                      <a className="underline" href={localArticle}>
                        {text(
                          locale,
                          'Read the local upgrade article',
                          'Leia o artigo sobre a atualização'
                        )}
                      </a>
                    </p>
                  ) : null}
                  <PublishedNotes release={latest} locale={locale} />
                  {older.length > 0 ? (
                    <details className="mt-3 rounded-lg border border-fd-border p-4">
                      <summary className="cursor-pointer text-sm font-medium">
                        {text(
                          locale,
                          `Previous releases (${older.length})`,
                          `Versões anteriores (${older.length})`
                        )}
                      </summary>
                      <ul className="mt-3 divide-y divide-fd-border">
                        {older.map((release) => {
                          const local = article(release);
                          return (
                            <li
                              key={release.tag}
                              className="flex flex-wrap items-center gap-x-3 gap-y-2 py-3"
                            >
                              <Version release={release} locale={locale} />
                              <ReleaseLink release={release} locale={locale} />
                              {local ? (
                                <a href={local} className="text-sm underline">
                                  {text(
                                    locale,
                                    'Local upgrade article',
                                    'Artigo sobre a atualização'
                                  )}
                                </a>
                              ) : null}
                            </li>
                          );
                        })}
                      </ul>
                    </details>
                  ) : null}
                </>
              )}
            </section>
          );
        })}
      </div>
    </>
  );
}
