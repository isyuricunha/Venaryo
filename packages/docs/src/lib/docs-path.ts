/** Next Link prefixes routes automatically; plain DOM URLs and fetch do not. */
const basePath = process.env.NEXT_PUBLIC_DOCS_BASE_PATH || '';

export function assetPath(path: string): string {
  return path.startsWith('/') && !path.startsWith('//')
    ? basePath + path
    : path;
}
