import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  RELEASE_PRODUCTS,
  type PublishedRelease,
  type ReleaseGroup,
  releaseDate,
} from '../lib/changelog-releases';

const RELEASES = 'https://github.com/isyuricunha/Venaryo/releases';

interface Props {
  groups: ReleaseGroup[];
  /** Existing detailed upgrade articles keyed by server version. */
  serverArticles?: Record<string, string>;
}

function Version({ release }: { release: PublishedRelease }) {
  return (
    <>
      <span className="rounded-md border border-fd-border bg-fd-muted/50 px-2 py-0.5 font-mono text-sm font-semibold">
        v{release.version}
      </span>
      <time
        className="text-xs text-fd-muted-foreground"
        dateTime={release.publishedAt}
      >
        {releaseDate(release.publishedAt)}
      </time>
    </>
  );
}

function ReleaseLink({ release }: { release: PublishedRelease }) {
  const title = RELEASE_PRODUCTS.find(
    ({ id }) => id === release.product
  )?.title;
  return (
    <a
      className="text-sm font-medium text-fd-foreground underline decoration-fd-muted-foreground underline-offset-4 hover:text-fd-primary"
      href={release.url}
      aria-label={`View ${title} v${release.version} on GitHub`}
    >
      View v{release.version} on GitHub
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

function PublishedNotes({ release }: { release: PublishedRelease }) {
  if (!release.notes) return null;
  const max = 12000;
  const excerpt = release.notes.slice(0, max);
  return (
    <details className="rounded-lg border border-fd-border bg-fd-card/50 p-4">
      <summary className="cursor-pointer font-medium">
        Release notes for v{release.version}
      </summary>
      <p className="mb-3 mt-4 text-xs text-fd-muted-foreground">
        Notes from the published release.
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
          Excerpt only. See the complete release notes on GitHub.
        </p>
      ) : null}
      <div className="mt-4">
        <ReleaseLink release={release} />
      </div>
    </details>
  );
}

export function ReleaseHistory({ groups, serverArticles = {} }: Props) {
  function article(release: PublishedRelease) {
    return release.product === 'server'
      ? serverArticles[release.version]
      : undefined;
  }

  return (
    <>
      <section aria-labelledby="latest-releases" className="mt-8">
        <h2 id="latest-releases" className="mb-3 text-xl font-semibold">
          Latest stable releases
        </h2>
        <p className="mb-4 text-sm text-fd-muted-foreground">
          Published versions in the GitHub release index. Each product is
          versioned independently; the grouped TV apps share one version.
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
                    {product.platform}
                  </p>
                </div>
                {latest ? (
                  <>
                    <div className="flex flex-wrap items-center gap-2">
                      <Version release={latest} />
                    </div>
                    <div className="mt-auto">
                      <ReleaseLink release={latest} />
                    </div>
                  </>
                ) : (
                  <p className="text-sm text-fd-muted-foreground">
                    Version not available in this index.{' '}
                    <a href={RELEASES} className="underline">
                      Browse published releases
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
                {product.title} history
              </h2>
              {!latest ? (
                <p className="mt-3 text-sm text-fd-muted-foreground">
                  No verified releases in this index.
                </p>
              ) : (
                <>
                  <div className="my-3 flex flex-wrap items-center gap-x-3 gap-y-2">
                    <Version release={latest} />
                    <span className="text-xs text-fd-muted-foreground">
                      Latest in index
                    </span>
                    <ReleaseLink release={latest} />
                  </div>
                  {localArticle ? (
                    <p className="mb-3 text-sm">
                      <a className="underline" href={localArticle}>
                        Read the local upgrade article
                      </a>
                    </p>
                  ) : null}
                  <PublishedNotes release={latest} />
                  {older.length > 0 ? (
                    <details className="mt-3 rounded-lg border border-fd-border p-4">
                      <summary className="cursor-pointer text-sm font-medium">
                        Previous releases ({older.length})
                      </summary>
                      <ul className="mt-3 divide-y divide-fd-border">
                        {older.map((release) => {
                          const local = article(release);
                          return (
                            <li
                              key={release.tag}
                              className="flex flex-wrap items-center gap-x-3 gap-y-2 py-3"
                            >
                              <Version release={release} />
                              <ReleaseLink release={release} />
                              {local ? (
                                <a href={local} className="text-sm underline">
                                  Local upgrade article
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
