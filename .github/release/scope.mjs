import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import {
  webLockProjection,
  serverLockProjection,
  releasePatchPaths,
} from './web-lock.mjs';

// These exact files orchestrate or validate releases rather than change the
// shipped runtime, installers, or packaging recipes. No wildcard exception
// is allowed for native app scripts, server source, or build workflows.
const releaseInfrastructure = new Set([
  '.github/release/app-version.sh',
  '.github/release/release_index.py',
  '.github/release/test-release-index.py',
  '.github/workflows/venaryo-release-index.yml',
  '.github/release/config.mjs',
  '.github/release/conventional.mjs',
  '.github/release/final-gate.mjs',
  '.github/release/publish.mjs',
  '.github/release/test-core-browser-boundary.mjs',
  '.github/workflows/release.yml',
  '.github/workflows/venaryo-container-check.yml',
  '.github/workflows/web-translations.yml',
  '.github/workflows/smart-tv-check.yml',
  '.github/workflows/venaryo-engine-check.yml',
  '.github/workflows/venaryo-engine-update.yml',
  '.github/workflows/update-header-presets.yml',
  '.github/workflows/smart-tv-build.yml',
  '.github/scripts/engine-update-branch.sh',
  '.github/scripts/engine_pins.py',
  'scripts/update-header-presets.mjs',
  '.prettierrc',
  'packages/frontend/eslint.config.mjs',
  '.github/workflows/android-check.yml',
  '.github/workflows/desktop-check.yml',
  '.github/scripts/test-engine-runtime.py',
  '.github/scripts/test_engine_branch.py',
  '.github/scripts/test_engine_pins.py',
  '.github/scripts/test-venaryo-browser-search.py',
  '.github/scripts/test-venaryo-browser-startup.py',
  '.github/scripts/test-venaryo-forwarded-proto.py',
  '.github/scripts/test-venaryo-ivybridge.sh',
  'scripts/docker/test-image-index.py',
  '.github/actions/venaryo-node/action.yml',
  '.github/scripts/test-venaryo-multi-playback.py',
  '.github/scripts/test-venaryo-packaged-media.sh',
  '.github/scripts/test-venaryo-public-title.py',
  '.github/scripts/test-venaryo-subrip.py',
  '.github/scripts/test-venaryo-surround.py',
  '.github/scripts/venaryo-check-format.sh',
  '.github/release/check-app-feed.py',
  '.github/release/scope.mjs',
  '.github/release/web-lock.mjs',
  '.github/release/package.json',
  '.github/release/package-lock.json',
  '.github/release/test-web-lock.mjs',
  '.github/scripts/venaryo-release-gates.py',
  '.github/workflows/venaryo-ci.yml',
  '.github/release/test-app-feed.py',
  '.github/release/test-app-links.py',
  '.github/release/test-app-version.py',
  '.github/release/test-app-workflows.mjs',
  '.github/release/test-dry-run.mjs',
  '.github/release/test-scope.mjs',
  '.github/release/server-catchup.mjs',
  '.github/release/test-server-catchup.mjs',
  '.github/scripts/test-venaryo-release.py',
  '.github/workflows/android-release.yml',
  '.github/workflows/desktop-release.yml',
  '.github/workflows/venaryo-app-release.yml',
  '.github/workflows/venaryo-product-scope.yml',
  '.github/workflows/venaryo-release-infrastructure.yml',
  '.github/workflows/venaryo-macos-capacity.yml',
  '.github/scripts/retry-macos-capacity.py',
  '.github/scripts/test-venaryo-macos-capacity.py',
  '.github/scripts/test-venaryo-discord-app-handoff.py',
  '.github/workflows/venaryo-desktop-auth-check.yml',
  'packages/android/scripts/test-release-feed.py',
  'packages/desktop/scripts/test-release-feed.py',
  'packages/desktop/scripts/test-release-publication.py',
  'packages/desktop/scripts/test-discord-macos.py',
  'packages/desktop/scripts/test-linux-callback.py',
  'packages/desktop/scripts/test-linux-url-integration.py',
]);

// Rsbuild embeds the web workspace in both native apps. UI components,
// styles and Tailwind preset are build inputs. Core contributes only these
// three browser runtime modules (its other web imports are type-only).
export const webCoreRuntimeFiles = [
  'packages/core/src/utils/languages.ts',
  'packages/core/src/utils/language-list.ts',
  'packages/core/src/utils/http/header-presets.ts',
];

const sharedFiles = new Set([
  ...webCoreRuntimeFiles,
  'packages/frontend/public/logo.png',
  'packages/frontend/public/favicon.ico',
  'packages/frontend/public/icon0.svg',
  'packages/frontend/public/apple-icon.png',
  'pnpm-workspace.yaml',
  'tsconfig.base.json',
  '.npmrc',
  '.pnpmfile.cjs',
  'pnpmfile.cjs',
]);

const webValidationFiles = new Set([
  'packages/web/eslint.config.mjs',
  'packages/web/scripts/browser-compat-smoke.py',
  'packages/web/scripts/playback-recovery.mjs',
  'packages/web/scripts/notices-browser.mjs',
]);

function webValidationOnly(file) {
  if (!/^(?:packages\/(?:web|ui)\/)/.test(file)) return false;
  return (
    webValidationFiles.has(file) ||
    /\.(?:md|mdx)$/i.test(file) ||
    /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(file) ||
    /^packages\/(?:web|ui)\/(?:docs|tests?|e2e|fixtures)\//.test(file) ||
    /\/(?:__tests__|__fixtures__)\//.test(file)
  );
}

// PWA assets are served by the server's Docker build (PAGE_ICONS=true),
// not by either native standalone workflow. Their change is server-owned.
const browserOnlyFiles = new Set([
  'packages/web/Dockerfile',
  'packages/web/nginx.conf',
  'packages/web/manifest.json',
]);

function sharedWebSource(file) {
  return (
    sharedFiles.has(file) ||
    (/^packages\/(?:web|ui)\//.test(file) &&
      !webValidationOnly(file) &&
      !browserOnlyFiles.has(file))
  );
}

// Published documentation and repository-only metadata are not runtime
// inputs. Actual app artwork lives in packages/frontend/public or the native
// packages; the root branding directory is used by the README only.
const docsFiles = new Set([
  'README.md',
  'packages/frontend/README.md',
  '.github/FUNDING.yml',
  '.github/workflows/docs.yml',
  '.github/workflows/venaryo-demo-pages.yml',
  'scripts/gen-env-docs.ts',
]);

function documentationOnly(file) {
  return (
    docsFiles.has(file) ||
    /^(?:packages\/docs|docs|demo|branding|\.vscode|\.github\/ISSUE_TEMPLATE)\//.test(
      file
    )
  );
}

// The inherited webOS/Tizen project has an independent check/build caller.
// Its standalone payload is not embedded in the server, Android or Desktop.
function separateTvProduct(file) {
  return file.startsWith('packages/smart-tv/');
}

const containerValidationInputs = new Set([
  '.github/workflows/venaryo-container-check.yml',
  '.github/scripts/test-venaryo-packaged-media.sh',
  '.github/scripts/test-venaryo-ivybridge.sh',
  'scripts/docker/test-image-index.py',
]);

const serverValidationInputs = new Set([
  '.github/actions/venaryo-node/action.yml',
  '.github/scripts/test-venaryo-packaged-media.sh',
  '.github/scripts/venaryo-check-format.sh',
  '.prettierrc',
  'packages/frontend/eslint.config.mjs',
]);

function typedTestOnly(file) {
  return (
    /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(file) ||
    /\/(?:__tests__|__fixtures__)\//.test(file)
  );
}

function backendValidationOnly(file) {
  if (webValidationOnly(file)) return true;
  return (
    /^packages\/(?:core|server|frontend)\//.test(file) &&
    (typedTestOnly(file) ||
      /^packages\/(?:core|server|frontend)\/(?:tests?|e2e|fixtures)\//.test(
        file
      ) ||
      /^packages\/(?:core|server|frontend)\/(?:vitest|playwright)\.config\.[cm]?[jt]s$/.test(
        file
      ))
  );
}

function nativeValidationOnly(file) {
  return (
    /^packages\/android\/(?:app|bridge|logs|playback|libs|mpv|exoplayer|downloads|natives)\/src\/(?:test|androidTest|testFixtures)(?:[A-Z][A-Za-z0-9]*)?\//.test(
      file
    ) ||
    /^packages\/android\/build-logic\/src\/test\//.test(file) ||
    /^packages\/android\/natives\/rust\/tests\//.test(file) ||
    /^packages\/desktop\/(?:(?:app|core)\/)?tests\//.test(file)
  );
}

const pureManifestScripts = {
  'package.json': ['test:release'],
  'packages/core/package.json': ['test', 'test:watch'],
  'packages/server/package.json': [
    'test',
    'test:watch',
    'test:episode-monitor',
  ],
  'packages/frontend/package.json': ['test', 'test:watch', 'typecheck', 'lint'],
  'packages/web/package.json': ['test:venaryo', 'typecheck', 'lint'],
  'packages/ui/package.json': ['typecheck'],
};

function manifestValidationOnly(file, before, after, cwd) {
  const ignored = pureManifestScripts[file];
  if (!ignored) return false;
  const old = gitFile(cwd, before, file);
  const current = gitFile(cwd, after, file);
  if (old === null || current === null) return false;
  function project(text) {
    const json = JSON.parse(text);
    if (!json || typeof json !== 'object' || Array.isArray(json))
      throw new Error('Invalid package manifest: ' + file);
    if (json.scripts !== undefined) {
      if (
        !json.scripts ||
        typeof json.scripts !== 'object' ||
        Array.isArray(json.scripts)
      )
        throw new Error('Invalid package scripts: ' + file);
      json.scripts = Object.fromEntries(
        Object.entries(json.scripts).filter(([key]) => !ignored.includes(key))
      );
      if (!Object.keys(json.scripts).length) delete json.scripts;
    }
    return json;
  }
  return isDeepStrictEqual(project(old), project(current));
}

export function owns(scope, file) {
  if (
    ![
      'server',
      'server-validation',
      'container-validation',
      'android',
      'desktop',
      'release-infrastructure',
    ].includes(scope)
  )
    throw new Error('Unknown release scope');
  if (scope === 'server-validation' && serverValidationInputs.has(file))
    return true;
  if (scope === 'container-validation' && containerValidationInputs.has(file))
    return true;
  if (scope === 'release-infrastructure')
    return releaseInfrastructure.has(file);
  if (
    releaseInfrastructure.has(file) ||
    documentationOnly(file) ||
    separateTvProduct(file)
  )
    return false;
  if (
    (scope === 'server' || scope === 'container-validation') &&
    (file === 'pnpm-lock.yaml' || file.startsWith('patches/'))
  )
    return false; // Evaluated using the server's actual dependency projection.
  if (
    scope === 'server' ||
    scope === 'server-validation' ||
    scope === 'container-validation'
  ) {
    return (
      (scope === 'server-validation' || !backendValidationOnly(file)) &&
      !/^(?:packages\/(?:android|desktop)\/|\.github\/workflows\/(?:android|desktop)-[^/]+\.ya?ml$)/.test(
        file
      )
    );
  }
  if (nativeValidationOnly(file)) return false;
  // The licensed product, unlike its download notes/README, actually ships this file.
  if (scope === 'desktop' && file === 'packages/desktop/THIRD-PARTY.md')
    return true;
  return (
    sharedWebSource(file) ||
    (file.startsWith('packages/' + scope + '/') && !file.endsWith('.md')) ||
    file === '.github/workflows/' + scope + '-build.yml'
  );
}

function gitFile(cwd, sha, file) {
  const exists = execFileSync(
    'git',
    ['ls-tree', '--name-only', sha, '--', file],
    {
      cwd,
      encoding: 'utf8',
    }
  );
  if (!exists.trim()) return null;
  return execFileSync('git', ['show', sha + ':' + file], {
    cwd,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
}

function rootBuildSettings(text) {
  const p = JSON.parse(text);
  return Object.fromEntries(
    [
      'packageManager',
      'engines',
      'workspaces',
      'pnpm',
      'overrides',
      'dependencies',
      'devDependencies',
      'optionalDependencies',
    ].map((key) => [key, p[key]])
  );
}

function coreBuildSettings(text) {
  const p = JSON.parse(text);
  // Core's browser modules have no npm runtime imports. A server-only
  // dependency upgrade must not force installers, but exports/type/scripts
  // and all other structural changes can affect the filtered build.
  return Object.fromEntries(
    Object.entries(p).filter(
      ([key]) =>
        ![
          'dependencies',
          'devDependencies',
          'optionalDependencies',
          'peerDependencies',
          'peerDependenciesMeta',
        ].includes(key)
    )
  );
}

function sharedDependencyChange(names, before, after, cwd) {
  const pair = (file) => [
    gitFile(cwd, before, file),
    gitFile(cwd, after, file),
  ];
  if (names.includes('package.json')) {
    const [old, current] = pair('package.json');
    if (
      !old ||
      !current ||
      !isDeepStrictEqual(rootBuildSettings(old), rootBuildSettings(current))
    )
      return true;
  }
  if (names.includes('packages/core/package.json')) {
    const [old, current] = pair('packages/core/package.json');
    if (
      !old ||
      !current ||
      !isDeepStrictEqual(coreBuildSettings(old), coreBuildSettings(current))
    )
      return true;
  }
  return releaseDependencyChange(names, before, after, cwd, 'web');
}

function releaseDependencyChange(names, before, after, cwd, product) {
  const pair = (file) => [
    gitFile(cwd, before, file),
    gitFile(cwd, after, file),
  ];
  const lockChanged = names.includes('pnpm-lock.yaml');
  const patchChanges = names.filter((name) => name.startsWith('patches/'));
  if (!lockChanged && !patchChanges.length) return false;
  const [old, current] = pair('pnpm-lock.yaml');
  if (old === null || current === null) {
    if (lockChanged) return true;
    throw new Error(
      'Cannot resolve dependency patch scope without both lockfiles'
    );
  }
  const project =
    product === 'server' ? serverLockProjection : webLockProjection;
  if (!isDeepStrictEqual(project(old), project(current))) return true;
  if (patchChanges.length) {
    const [oldWorkspace, newWorkspace] = pair('pnpm-workspace.yaml');
    const patchPaths = new Set([
      ...releasePatchPaths(old, oldWorkspace, product),
      ...releasePatchPaths(current, newWorkspace, product),
    ]);
    if (patchChanges.some((path) => patchPaths.has(path))) return true;
  }
  return false;
}

// GitHub's changed-files path filters can truncate large pushes. Inspect both
// trees; moves across products must count on both sides. Never guess on error.
export function changed(scope, before, after, cwd) {
  if (!/^[a-f0-9]{40}(?:\^1)?$/.test(before) || !/^[a-f0-9]{40}$/.test(after)) {
    throw new Error('Invalid release revisions');
  }
  if (/^0{40}$/.test(before) || /^0{40}$/.test(after)) return false;
  const names = execFileSync(
    'git',
    [
      'diff',
      '--name-only',
      '-z',
      '--no-renames',
      '--no-ext-diff',
      '--no-textconv',
      before,
      after,
      '--',
    ],
    { cwd, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }
  );
  let files = names.split('\0').filter(Boolean);
  if (scope !== 'server-validation' && scope !== 'release-infrastructure')
    files = files.filter(
      (file) => !manifestValidationOnly(file, before, after, cwd)
    );
  if (
    (scope === 'android' || scope === 'desktop') &&
    sharedDependencyChange(files, before, after, cwd)
  )
    return true;
  if (
    (scope === 'server' || scope === 'container-validation') &&
    releaseDependencyChange(files, before, after, cwd, 'server')
  )
    return true;
  return files.some((file) => owns(scope, file));
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const [scope, before, after] = process.argv.slice(2);
  console.log('eligible=' + changed(scope, before, after, process.cwd()));
}
