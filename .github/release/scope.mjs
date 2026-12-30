import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import {
  webLockProjection,
  serverLockProjection,
  tvLockProjection,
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
  '.github/workflows/smart-tv-release.yml',
  '.github/release/tv-packages.py',
  '.github/release/android_tv.py',
  '.github/release/test-android-tv.py',
  '.github/release/test-tv-packages.py',
  '.github/release/test-tv-routing.mjs',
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
  'packages/web/scripts/smart-tv-signin.mjs',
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
  'scripts/env-docs-i18n.ts',
  'scripts/env-docs-i18n.test.ts',
  'scripts/env-docs.pt-br.json',
]);

function documentationOnly(file) {
  return (
    docsFiles.has(file) ||
    file.startsWith('scripts/env-docs-pt-br/') ||
    /^(?:packages\/docs|docs|demo|branding|\.vscode|\.github\/ISSUE_TEMPLATE)\//.test(
      file
    )
  );
}

// Native TV packaging and the Roku client do not ship in other products.
// Dedicated TV source sets are not part of the mobile APK. Keep shared
// native code/build recipes classified for both products.
function androidTvOnly(file) {
  return (
    /^packages\/android\/(?:app\/src\/(?:tv|testTv|androidTestTv)\/|scripts\/.*android-tv[^/]*$)/.test(
      file
    ) ||
    file ===
      'packages/android/app/src/main/kotlin/io/github/viren070/aiostreams/TvUpdateFeed.kt'
  );
}

function androidRuntime(file) {
  return (
    file.startsWith('packages/android/') &&
    !/\.mdx?$/i.test(file) &&
    !nativeValidationOnly(file) &&
    !/^packages\/android\/app\/src\/(?:mobile|testMobile|androidTestMobile)\//.test(
      file
    ) &&
    file !== 'packages/android/web-app.lock' &&
    file !== 'packages/android/version.txt' &&
    !file.startsWith('packages/android/scripts/')
  );
}

function separateTvProduct(file) {
  return /^(?:packages\/(?:smart-tv|roku)\/)/.test(file);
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

const tvBuildInputs = new Set([
  '.github/workflows/smart-tv-build.yml',
  '.github/workflows/smart-tv-check.yml',
  '.github/workflows/smart-tv-release.yml',
  '.github/release/scope.mjs',
  '.github/release/web-lock.mjs',
  '.github/release/tv-packages.py',
  '.github/release/android_tv.py',
  '.github/release/test-android-tv.py',
]);

function tvOwns(scope, file) {
  if (tvBuildInputs.has(file)) return true;
  if (/\.mdx?$/i.test(file)) return false;
  if (scope === 'roku') return file.startsWith('packages/roku/');
  if (scope === 'android-tv')
    return (
      sharedWebSource(file) ||
      (file.startsWith('packages/android/') &&
        ![
          'packages/android/version.txt',
          'packages/android/web-app.lock',
        ].includes(file)) ||
      file === '.github/release/android_tv.py'
    );
  if (file.startsWith('packages/smart-tv/')) {
    if (file.startsWith('packages/smart-tv/tizen/')) return scope === 'tizen';
    if (/^packages\/smart-tv\/webos(?:-service)?\//.test(file))
      return scope === 'webos';
    return file !== 'packages/smart-tv/web-app.lock';
  }
  // Host code is statically imported into the standalone web app. Tests are
  // validation-only: they must not mint a server or handheld app version.
  if (
    /^packages\/web\/src\/lib\/hosts\/(webos|tizen)\/.*\.test\.[cm]?[jt]sx?$/.test(
      file
    )
  )
    return file.startsWith('packages/web/src/lib/hosts/' + scope + '/');
  return (
    sharedWebSource(file) ||
    [
      'packages/web/scripts/smart-tv-signin.mjs',
      'packages/web/licenses-plugin.test.ts',
      'packages/web/src/lib/jellyfin/app-auth.test.ts',
      'packages/web/src/lib/jellyfin/password-login.test.ts',
      'demo/package.json',
      'demo/package-lock.json',
    ].includes(file)
  );
}

// Only inputs shipped in the grouped TV release may allocate a new version.
function tvReleaseOwns(file) {
  if (
    releaseInfrastructure.has(file) ||
    documentationOnly(file) ||
    /\.mdx?$/i.test(file) ||
    typedTestOnly(file)
  )
    return false;
  if (/^packages\/roku\//.test(file))
    return !/^packages\/roku\/(?:tests|tools\/validation)\//.test(file);
  if (/^packages\/smart-tv\//.test(file))
    return (
      !/^packages\/smart-tv\/tests\//.test(file) &&
      file !== 'packages/smart-tv/web-app.lock'
    );
  return sharedWebSource(file) || androidRuntime(file);
}

export function owns(scope, file) {
  if (scope === 'tv-release') return tvReleaseOwns(file);
  if (['webos', 'tizen', 'roku', 'android-tv'].includes(scope))
    return tvOwns(scope, file);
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
    separateTvProduct(file) ||
    androidTvOnly(file)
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

// Lingui regenerates exactly these two catalogs. Other locale files, headers,
// translator comments, flags, messages and translations remain release inputs.
const generatedSourceCatalogs = new Set([
  'packages/web/src/locales/en-GB.po',
  'packages/web/src/locales/messages.pot',
]);

// Project the canonical, unfolded Lingui PO format. Treat unfamiliar syntax,
// malformed strings, duplicate gettext keys or compiled Lingui ID collisions
// as runtime changes rather than attempting a general-purpose PO parser.
// The current Lingui formatter generates IDs from message + U+001F + context
// (SHA-256, first six base64url characters). Explicit IDs retain their text.
function sourceCatalogProjection(text) {
  if (!text.endsWith('\n') || /[\r\0\uFEFF\uFFFD]/.test(text)) return null;
  const [header, ...entries] = text.slice(0, -1).split('\n\n');
  if (!entries.length) return null;
  const headerLines = header.split('\n');
  const quoted = (line) => {
    if (!/^"(?:[^"\\]|\\["\\n])*"$/.test(line))
      throw new Error('Invalid PO string');
    return JSON.parse(line);
  };
  try {
    if (headerLines[0] !== 'msgid ""' || headerLines[1] !== 'msgstr ""')
      return null;
    const fields = headerLines.slice(2).map(quoted);
    if (
      !fields.includes('X-Generator: @lingui/cli\n') ||
      !fields.includes('Content-Type: text/plain; charset=utf-8\n') ||
      fields.some((field) => !/^[^:\n]+: [^\n]*\n$/.test(field)) ||
      new Set(fields.map((field) => field.split(':', 1)[0])).size !==
        fields.length
    )
      return null;
    const keys = new Set();
    const linguiIds = new Set();
    const projected = [];
    for (const block of entries) {
      const lines = block.split('\n');
      let i = 0;
      const comments = [];
      while (lines[i]?.startsWith('#')) {
        const line = lines[i++];
        if (line.startsWith('#:')) {
          if (
            !/^#: src\/[A-Za-z0-9_./@()+\[\]-]+\.(?:ts|tsx)(?::[1-9][0-9]*)?$/.test(
              line
            )
          )
            return null;
        } else {
          if (
            !/^#(?:[.,]? |$)/.test(line) ||
            // The PO parser trims comment payloads, including non-ASCII
            // whitespace. A padded explicit-ID marker must never evade the
            // collision check; only canonical comment boundaries are safe.
            /^#(?:[.,]? )[\s\p{White_Space}\p{Cc}\p{Cf}]/u.test(line) ||
            /[\s\p{White_Space}\p{Cc}\p{Cf}]$/u.test(line)
          )
            return null;
          comments.push(line);
        }
      }
      let context = '';
      if (lines[i]?.startsWith('msgctxt '))
        context = quoted(lines[i++].slice(8));
      if (
        lines.length - i !== 2 ||
        !lines[i].startsWith('msgid ') ||
        !lines[i + 1].startsWith('msgstr ')
      )
        return null;
      const message = quoted(lines[i].slice(6));
      quoted(lines[i + 1].slice(7));
      if (!message || message.includes('\0') || context.includes('\0'))
        return null;
      const key = JSON.stringify([message, context]);
      const id = comments.includes('#. js-lingui-explicit-id')
        ? message
        : createHash('sha256')
            .update(message + '\x1f' + context)
            .digest('base64url')
            .slice(0, 6);
      if (keys.has(key) || linguiIds.has(id)) return null;
      keys.add(key);
      linguiIds.add(id);
      // No normalization of substantive text, whitespace, or comment order.
      projected.push(lines.filter((line) => !line.startsWith('#:')).join('\n'));
    }
    return [header, ...projected.sort()];
  } catch {
    return null;
  }
}

function sourceCatalogMetadataOnly(file, before, after, cwd) {
  if (!generatedSourceCatalogs.has(file)) return false;
  const read = (revision) => {
    // lstat-equivalent for historical Git trees. Do not ignore additions,
    // deletions, mode changes, symlinks or text with invalid byte encoding.
    const entry = execFileSync('git', ['ls-tree', '-z', revision, '--', file], {
      cwd,
      encoding: 'utf8',
    });
    const match = /^100644 blob ([a-f0-9]{40})\t([^\0]+)\0$/.exec(entry);
    if (!match || match[2] !== file) return null;
    const bytes = execFileSync('git', ['cat-file', 'blob', match[1]], {
      cwd,
      maxBuffer: 32 * 1024 * 1024,
    });
    const text = bytes.toString('utf8');
    if (!Buffer.from(text, 'utf8').equals(bytes)) return null;
    return sourceCatalogProjection(text);
  };
  const old = read(before);
  const current = read(after);
  return old !== null && current !== null && isDeepStrictEqual(old, current);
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

function sharedDependencyChange(names, before, after, cwd, product = 'web') {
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
  return releaseDependencyChange(names, before, after, cwd, product);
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
    product === 'server'
      ? serverLockProjection
      : product === 'tv'
        ? tvLockProjection
        : webLockProjection;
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
  if (
    scope === 'release-infrastructure' &&
    files.some((file) => sourceCatalogMetadataOnly(file, before, after, cwd))
  )
    return true;
  if (
    [
      'server',
      'container-validation',
      'desktop',
      'android',
      'webos',
      'tizen',
      'android-tv',
      'tv-release',
    ].includes(scope)
  )
    files = files.filter(
      (file) =>
        !manifestValidationOnly(file, before, after, cwd) &&
        !sourceCatalogMetadataOnly(file, before, after, cwd)
    );
  if (
    ['webos', 'tizen', 'tv-release'].includes(scope) &&
    sharedDependencyChange(files, before, after, cwd, 'tv')
  )
    return true;
  if (
    (scope === 'android' || scope === 'desktop' || scope === 'android-tv') &&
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
