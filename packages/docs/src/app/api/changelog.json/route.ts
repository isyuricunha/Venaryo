import { assetPath } from '@/lib/docs-path';
import { getChangelogEntries } from '@/lib/source';
import { getChangelogRows, getReleaseGroups } from '@/lib/changelog-releases';
import releaseSnapshot from '@/lib/releases.generated.json';

export const revalidate = false;
export const dynamic = 'force-static';
export function GET() {
  const legacy = getChangelogEntries().map((page) => {
    const version = page.data.version ?? null;
    return {
      serverVersion:
        version && page.slugs[0] === `venaryo-server-${version}`
          ? version
          : undefined,
      row: {
        version,
        title: page.data.title,
        description: page.data.description ?? null,
        date: new Date(page.data.date).toISOString().slice(0, 10),
        url: assetPath(page.url),
      },
    };
  });
  const entries = getChangelogRows(getReleaseGroups(releaseSnapshot), legacy);

  return Response.json(entries, {
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'public, max-age=600, stale-while-revalidate=86400',
    },
  });
}
