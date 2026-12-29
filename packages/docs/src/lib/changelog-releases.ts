const RELEASES = 'https://github.com/isyuricunha/Venaryo/releases';

export const RELEASE_PRODUCTS = [
  {
    id: 'server',
    title: 'Venaryo Server',
    platform: 'Self-hosted server and web player',
    anchor: 'server-releases',
  },
  {
    id: 'desktop',
    title: 'Venaryo Desktop',
    platform: 'Windows, macOS and Linux',
    anchor: 'desktop-releases',
  },
  {
    id: 'android',
    title: 'Venaryo Android',
    platform: 'Android phones and tablets',
    anchor: 'android-releases',
  },
  {
    id: 'tv',
    title: 'Venaryo TV',
    platform: 'Android TV, LG webOS, Samsung Tizen and Roku',
    anchor: 'tv-releases',
  },
] as const;

export type ProductId = (typeof RELEASE_PRODUCTS)[number]['id'];
type Product = (typeof RELEASE_PRODUCTS)[number];

export interface PublishedRelease {
  product: ProductId;
  version: string;
  tag: string;
  publishedAt: string;
  url: string;
  notes: string;
}

export interface ReleaseGroup {
  product: Product;
  releases: PublishedRelease[];
}

export interface ChangelogRow {
  version: string | null;
  title: string;
  description: string | null;
  date: string;
  url: string;
}

export interface LegacyChangelogRow {
  row: ChangelogRow;
  /** Used only to avoid duplicating an existing local article in the API. */
  serverVersion?: string;
}

function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function versionParts(version: string): number[] | null {
  if (!/^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/.test(version))
    return null;
  const parts = version.split('.').map(Number);
  return parts.every(Number.isSafeInteger) ? parts : null;
}

function matchesTag(product: ProductId, tag: string, version: string): boolean {
  if (product === 'server') return tag === `venaryo-v${version}`;
  if (product === 'tv') return tag === `venaryo-tv-v${version}`;
  if (
    tag === `${product}-v${version}` ||
    tag === `venaryo-${product}-v${version}`
  )
    return true;

  // Versioned native app releases include the server base and build timestamp.
  const match =
    /^venaryo-v[0-9]+\.[0-9]+\.[0-9]+\.[0-9]{14}-(desktop|android)-v(.+)$/.exec(
      tag
    );
  return match?.[1] === product && match[2] === version;
}

function parseRelease(
  product: ProductId,
  value: unknown
): PublishedRelease | null {
  const row = object(value);
  const { version, tag, publishedAt, url, notes } = row;
  if (
    row.draft ||
    row.prerelease ||
    typeof version !== 'string' ||
    !versionParts(version) ||
    typeof tag !== 'string' ||
    !matchesTag(product, tag, version) ||
    url !== `${RELEASES}/tag/${tag}` ||
    typeof publishedAt !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(publishedAt) ||
    !Number.isFinite(Date.parse(publishedAt))
  ) {
    return null;
  }
  return {
    product,
    version,
    tag,
    publishedAt,
    url,
    notes: typeof notes === 'string' ? notes.trim() : '',
  };
}

function newestFirst(a: PublishedRelease, b: PublishedRelease): number {
  const left = versionParts(a.version)!;
  const right = versionParts(b.version)!;
  for (let i = 0; i < 3; i++) {
    if (left[i] !== right[i]) return right[i] - left[i];
  }
  return Date.parse(b.publishedAt) - Date.parse(a.publishedAt);
}

/** Only the generated, published GitHub release index is used for versions. */
export function getReleaseGroups(snapshot: unknown): ReleaseGroup[] {
  const data = object(snapshot);
  const latest = data.schemaVersion === 1 ? object(data.latest) : {};
  const history = data.schemaVersion === 1 ? object(data.history) : {};

  return RELEASE_PRODUCTS.map((product) => {
    const entries = history[product.id];
    const candidates = [
      latest[product.id],
      ...(Array.isArray(entries) ? entries : []),
    ]
      .map((entry) => parseRelease(product.id, entry))
      .filter((entry): entry is PublishedRelease => entry !== null)
      .sort(newestFirst);

    // A version belongs to one product; a rolling alias is never a release.
    // Prefer the newest matching publication rather than an older duplicate.
    const seen = new Set<string>();
    const distinct = candidates.filter((entry) => {
      if (seen.has(entry.version)) return false;
      seen.add(entry.version);
      return true;
    });
    return { product, releases: distinct };
  });
}

export function releaseDate(publishedAt: string): string {
  return new Date(publishedAt).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

/** Existing local article URLs stay exactly as they were in the public array. */
export function getChangelogRows(
  groups: ReleaseGroup[],
  legacy: LegacyChangelogRow[]
): ChangelogRow[] {
  const existingServerVersions = new Set(
    legacy.map(({ serverVersion }) => serverVersion).filter(Boolean)
  );
  const rows = legacy.map(({ row }) => row);
  for (const group of groups) {
    for (const release of group.releases) {
      if (
        group.product.id === 'server' &&
        existingServerVersions.has(release.version)
      )
        continue;
      rows.push({
        version: release.version,
        title: `${group.product.title} ${release.version}`,
        description: `Stable ${group.product.title} release. Read the published release notes.`,
        date: release.publishedAt.slice(0, 10),
        url: release.url,
      });
    }
  }
  return rows.sort((a, b) => b.date.localeCompare(a.date));
}

export function releaseSectionUrl(anchor: Product['anchor']): string {
  return `/changelog#${anchor}`;
}
