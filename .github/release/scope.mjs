import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

// These exact files orchestrate or validate releases rather than change the
// shipped runtime, installers, or packaging recipes. No wildcard exception
// is allowed for native app scripts, server source, or build workflows.
const releaseInfrastructure = new Set([
  '.github/release/app-version.sh',
  '.github/release/check-app-feed.py',
  '.github/release/scope.mjs',
  '.github/release/test-app-feed.py',
  '.github/release/test-app-links.py',
  '.github/release/test-app-version.py',
  '.github/release/test-app-workflows.mjs',
  '.github/release/test-dry-run.mjs',
  '.github/release/test-scope.mjs',
  '.github/scripts/test-venaryo-release.py',
  '.github/workflows/android-release.yml',
  '.github/workflows/desktop-release.yml',
  '.github/workflows/venaryo-app-release.yml',
  '.github/workflows/venaryo-product-scope.yml',
  '.github/workflows/venaryo-release-infrastructure.yml',
  '.github/workflows/venaryo-desktop-auth-check.yml',
  'packages/android/scripts/test-release-feed.py',
  'packages/desktop/scripts/test-release-feed.py',
  'packages/desktop/scripts/test-release-publication.py',
  'packages/desktop/scripts/test-discord-macos.py',
]);

export function owns(scope, file) {
  if (!['server', 'android', 'desktop', 'release-infrastructure'].includes(scope))
    throw new Error('Unknown release scope');
  if (scope === 'release-infrastructure') return releaseInfrastructure.has(file);
  if (releaseInfrastructure.has(file)) return false;
  if (scope === 'server') {
    return !/^(?:packages\/(?:android|desktop)\/|\.github\/workflows\/(?:android|desktop)-[^/]+\.ya?ml$)/.test(
      file
    );
  }
  return (
    (file.startsWith('packages/' + scope + '/') && !file.endsWith('.md')) ||
    file === '.github/workflows/' + scope + '-build.yml'
  );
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
  return names.split('\0').some((file) => file.length > 0 && owns(scope, file));
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const [scope, before, after] = process.argv.slice(2);
  console.log('eligible=' + changed(scope, before, after, process.cwd()));
}
