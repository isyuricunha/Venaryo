import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const webRoots = ['packages/web', 'packages/ui'];
// The root toolchain and these workspaces build the shipped server and its web
// clients. The independently published docs and smart-TV workspaces are not
// server runtime/build inputs.
const serverRoots = [
  '.',
  'packages/core',
  'packages/server',
  'packages/frontend',
  'packages/web',
  'packages/ui',
];
const linkTargets = {
  '@aiostreams/core': 'link:../core',
  '@aiostreams/ui': 'link:../ui',
};
const importerFields = [
  'dependencies',
  'devDependencies',
  'optionalDependencies',
];
const snapshotFields = ['dependencies', 'optionalDependencies'];

function mapping(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Unsupported pnpm lock structure: ' + label);
  return value;
}

function parse(text) {
  // Loaded only for lock/patch changes (scope CI installs the pinned tools).
  return require('js-yaml').load(text);
}

function lockProjection(text, roots) {
  const lock = mapping(parse(text), 'lockfile');
  if (!['9.0', '9'].includes(String(lock.lockfileVersion)))
    throw new Error('Unsupported pnpm lock version for web release scope');
  const importers = mapping(lock.importers, 'importers');
  const allSnapshots = mapping(lock.snapshots, 'snapshots');
  const allPackages = mapping(lock.packages, 'packages');
  const selected = {};
  const snapshots = {};
  const packages = {};
  const pending = [];

  // The standalone build installs web and UI (including build devDeps).
  // Core is declared there but only three dependency-free browser modules
  // are imported as runtime code; the rest of core's graph is backend-only.
  for (const root of roots) {
    const importer = mapping(importers[root], root);
    selected[root] = importer;
    for (const field of importerFields) {
      for (const [name, dep] of Object.entries(importer[field] ?? {})) {
        pending.push([name, mapping(dep, name).version, root]);
      }
    }
  }

  while (pending.length) {
    const [name, ref, from] = pending.pop();
    if (typeof ref !== 'string')
      throw new Error(
        'Unresolved web lock reference: ' + name + ' from ' + from
      );
    if (ref.startsWith('link:') || ref.startsWith('workspace:')) {
      if (!roots.includes(from) || linkTargets[name] !== ref)
        throw new Error(
          'Unreviewed web workspace link: ' + name + ' from ' + from
        );
      continue;
    }
    const key = [name + '@' + ref, ref, ref.replace(/^npm:/, '')].find((key) =>
      Object.hasOwn(allSnapshots, key)
    );
    if (!key)
      throw new Error('Unresolved web lock snapshot: ' + name + '@' + ref);
    if (Object.hasOwn(snapshots, key)) continue;
    const snapshot = mapping(allSnapshots[key], key);
    snapshots[key] = snapshot;
    // pnpm 9 stores peer/patch-qualified snapshots separately from base
    // metadata, which also carries resolution/integrity.
    const base = key.split('(')[0];
    packages[base] = mapping(allPackages[base], base);
    for (const field of snapshotFields) {
      for (const [dep, version] of Object.entries(snapshot[field] ?? {}))
        pending.push([dep, version, key]);
    }
  }

  const patches = {};
  for (const [key, value] of Object.entries(lock.patchedDependencies ?? {})) {
    if (
      Object.keys(packages).some(
        (pkg) => pkg === key || pkg.slice(0, pkg.lastIndexOf('@')) === key
      )
    )
      patches[key] = value;
  }
  const global = {};
  for (const [key, value] of Object.entries(lock)) {
    if (
      !['importers', 'packages', 'snapshots', 'patchedDependencies'].includes(
        key
      )
    )
      global[key] = value;
  }
  return { global, importers: selected, snapshots, packages, patches };
}

export function webLockProjection(text) {
  return lockProjection(text, webRoots);
}

export function tvLockProjection(text) {
  return lockProjection(text, ['.', ...webRoots, 'packages/smart-tv']);
}

export function serverLockProjection(text) {
  return lockProjection(text, serverRoots);
}

export function releasePatchPaths(lockText, workspaceText, product) {
  const { patches } =
    product === 'server'
      ? serverLockProjection(lockText)
      : product === 'tv'
        ? tvLockProjection(lockText)
        : webLockProjection(lockText);
  const workspace = mapping(parse(workspaceText), 'workspace');
  const configured = workspace.patchedDependencies ?? {};
  return Object.keys(patches).map((key) => {
    const value = configured[key];
    const path = typeof value === 'string' ? value : value?.path;
    if (typeof path !== 'string' || !path.startsWith('patches/'))
      throw new Error('Unreviewed web dependency patch path: ' + key);
    return path;
  });
}
