import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const sharedAppFeeds = new Set([
  '.github/release/check-app-feed.py',
  '.github/release/app-version.sh',
]);
const sharedAppTests = new Set([
  '.github/release/test-app-feed.py',
  '.github/release/test-app-links.py',
  '.github/release/test-app-version.py',
]);

export function owns(scope, file) {
  if (sharedAppTests.has(file)) return false;
  if (sharedAppFeeds.has(file))
    return scope === 'desktop' || scope === 'android';
  if (scope === 'server') {
    return !/^(?:packages\/(?:android|desktop)\/|\.github\/workflows\/(?:android|desktop)-[^/]+\.ya?ml$)/.test(
      file
    );
  }
  if (scope !== 'android' && scope !== 'desktop')
    throw new Error('Unknown release scope');
  return (
    (file.startsWith('packages/' + scope + '/') && !file.endsWith('.md')) ||
    file === '.github/workflows/' + scope + '-build.yml' ||
    file === '.github/workflows/' + scope + '-release.yml'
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
