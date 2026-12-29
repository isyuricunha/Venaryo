import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import type { RsbuildPlugin } from '@rsbuild/core';

/** The code's name for the list's file, which the plugin swaps for the real one. */
export const LICENSES_FILE = '__AIOSTREAMS_LICENSES_FILE__';

const LICENCE_FILE = /^(licen[cs]e|copying|notice)([.-]|$)/i;
/** Also `<project>-COPYING.LGPLv2.1` and the like, and the note on where LGPL code's source is. */
const SERVED_LICENCE_FILE = /(^|-)(licen[cs]e|copying|notice|source)([.-]|$)/i;

interface Library {
  name: string;
  version?: string;
  licence?: string;
  url?: string;
  texts: number[];
}

interface PackageJson {
  name?: string;
  version?: string;
  license?: string | { type?: string };
  licenses?: { type?: string }[];
  homepage?: string;
  repository?: string | { url?: string };
}

/** `<...>/node_modules/<name>` or `<...>/node_modules/@scope/name`, for a file in a package. */
function packageRoot(file: string): string | null {
  const parts = file.split(/[\\/]/);
  const at = parts.lastIndexOf('node_modules');
  if (at < 0 || at + 1 >= parts.length) return null;
  return parts.slice(0, at + (parts[at + 1].startsWith('@') ? 3 : 2)).join('/');
}

/** Paths from `root`, from its folders too where `deep`, as a package the app serves whole carries others' code in them. */
function licenceFiles(root: string, deep: boolean, folder = ''): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(`${root}/${folder}`, {
    withFileTypes: true,
  })) {
    const path = folder ? `${folder}/${entry.name}` : entry.name;
    if (!entry.isDirectory()) {
      if ((deep ? SERVED_LICENCE_FILE : LICENCE_FILE).test(entry.name))
        found.push(path);
    } else if (deep && entry.name !== 'node_modules')
      found.push(...licenceFiles(root, deep, path));
  }
  return found.sort();
}

function licenceOf(json: PackageJson): string | undefined {
  if (typeof json.license === 'string') return json.license;
  if (json.license?.type) return json.license.type;
  const types = json.licenses?.map((l) => l.type).filter(Boolean);
  return types?.length ? types.join(' OR ') : undefined;
}

function urlOf(json: PackageJson): string | undefined {
  const repository =
    typeof json.repository === 'string'
      ? json.repository
      : json.repository?.url;
  const url =
    json.homepage ??
    repository
      ?.replace(/^git\+/, '')
      .replace(/^git:\/\//, 'https://')
      .replace(/\.git$/, '');
  return url?.startsWith('https://') ? url : undefined;
}

// Compare code units rather than depending on the build runner's locale or ICU.
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Collect notices independently of module discovery order and installation path.
 * Multiple copies with identical metadata may have different notice files; keep
 * their union. Variants with different metadata are separate library records.
 */
export function buildLicenseManifest(
  roots: Iterable<string>,
  served: readonly string[] = []
): { texts: string[]; libraries: Library[] } {
  const servedRoots = new Set(served);
  const discovered = new Set([...servedRoots, ...roots]);
  const libraries = new Map<
    string,
    { metadata: Omit<Library, 'texts'>; texts: Set<string> }
  >();
  const allTexts = new Set<string>();

  for (const root of discovered) {
    let json: PackageJson;
    try {
      json = JSON.parse(readFileSync(`${root}/package.json`, 'utf8'));
    } catch {
      continue;
    }
    if (!json.name) continue;
    const metadata = {
      name: json.name,
      version: json.version,
      licence: licenceOf(json),
      url: urlOf(json),
    };
    const key = JSON.stringify(metadata);
    let library = libraries.get(key);
    if (!library) {
      library = { metadata, texts: new Set() };
      libraries.set(key, library);
    }
    for (const file of licenceFiles(root, servedRoots.has(root))) {
      const text = readFileSync(`${root}/${file}`, 'utf8').trim();
      library.texts.add(text);
      allTexts.add(text);
    }
  }

  // IDs are assigned only after collecting the complete set, so parallel
  // module discovery cannot change the content hash or references to this asset.
  const texts = [...allTexts].sort(compare);
  const ids = new Map(texts.map((text, id) => [text, id]));
  return {
    texts,
    libraries: [...libraries.entries()]
      .sort(
        ([aKey, a], [bKey, b]) =>
          compare(a.metadata.name, b.metadata.name) ||
          compare(a.metadata.version ?? '', b.metadata.version ?? '') ||
          compare(aKey, bKey)
      )
      .map(([, library]) => ({
        ...library.metadata,
        texts: [...library.texts]
          .map((text) => ids.get(text)!)
          .sort((a, b) => a - b),
      })),
  };
}

/**
 * Lists the npm packages the bundle holds code from, and the `served` package roots the app
 * copies out as files, with their licence texts, as `static/licenses.<hash>.json`, and points
 * the code's `__LICENSES_FILE__` at it.
 */
export const pluginLicenses = (served: string[] = []): RsbuildPlugin => ({
  name: 'aiostreams:licenses',
  setup(api) {
    api.processAssets({ stage: 'additional' }, ({ compilation, sources }) => {
      const roots = new Set<string>();
      for (const module of compilation.modules) {
        const resource = (module as { resource?: string }).resource;
        const root = resource && packageRoot(resource.split('?')[0]);
        if (root) roots.add(root);
      }
      const list = JSON.stringify(buildLicenseManifest(roots, served));
      const hash = createHash('sha256').update(list).digest('hex').slice(0, 8);
      const file = `static/licenses.${hash}.json`;
      compilation.emitAsset(file, new sources.RawSource(list));
      for (const asset of compilation.getAssets()) {
        if (!asset.name.endsWith('.js')) continue;
        const code = asset.source.source().toString();
        if (!code.includes(LICENSES_FILE)) continue;
        const replaced = new sources.ReplaceSource(asset.source);
        for (
          let at = code.indexOf(LICENSES_FILE);
          at >= 0;
          at = code.indexOf(LICENSES_FILE, at + 1)
        )
          replaced.replace(at, at + LICENSES_FILE.length - 1, file);
        compilation.updateAsset(asset.name, replaced);
      }
    });
  },
});
