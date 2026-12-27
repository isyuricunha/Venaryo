import { execFileSync, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { changed } from './scope.mjs';

const sha = /^[a-f0-9]{40}$/;
const stable = /^venaryo-v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

// The app archive tags deliberately start with "venaryo-v". A fourth numeric
// field, prerelease/build suffix, or legacy rolling channel is not a stable
// server tag. Select by version, not git tag date or the global latest release.
function latestServerTag(tags) {
  let latest;
  for (const name of tags) {
    const match = stable.exec(name);
    if (!match) continue;
    const version = match.slice(1).map((value) => BigInt(value));
    const first =
      latest && version.findIndex((v, i) => v !== latest.version[i]);
    if (!latest || (first >= 0 && version[first] > latest.version[first])) {
      latest = { name, version };
    }
  }
  return latest?.name;
}

function gitTest(args, cwd) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (result.status === 0 || result.status === 1) return result.status === 0;
  throw result.error ?? new Error('Cannot verify release history: ' + args[0]);
}

// This helper only decides which checks are necessary. Semantic Release still
// evaluates server-owned commits, and the release writer still requires a
// successful five-job gate on the current protected branch tip.
export function catchupPlan(before, after, cwd, readRelease) {
  if (![before, after].every((rev) => sha.test(rev))) {
    throw new Error('Invalid catch-up revisions');
  }
  if (before === after || [before, after].includes('0'.repeat(40))) return null;
  if (!gitTest(['merge-base', '--is-ancestor', before, after], cwd))
    return null;
  // A docs-only, app-only, or mixed native product push must not release a
  // pending server version. A test-only repair must already run server CI.
  if (
    !changed('server-validation', before, after, cwd) ||
    changed('server', before, after, cwd) ||
    changed('desktop', before, after, cwd) ||
    changed('android', before, after, cwd)
  )
    return null;

  const git = (...args) =>
    execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  const tag = latestServerTag(git('tag', '--list', 'venaryo-v*').split('\n'));
  if (!tag) return null; // No stable baseline: never bootstrap from a test fix.
  const base = git('rev-parse', '--verify', 'refs/tags/' + tag + '^{commit}');
  if (
    !sha.test(base) ||
    !gitTest(['merge-base', '--is-ancestor', base, before], cwd)
  ) {
    return null; // Do not select a different version after a rewrite or race.
  }
  if (base === before) return null; // Exact push already proved test-only.
  const release = readRelease(tag);
  if (
    !release ||
    release.tag_name !== tag ||
    release.refOid !== git('rev-parse', '--verify', 'refs/tags/' + tag) ||
    release.draft !== false ||
    release.prerelease !== false ||
    typeof release.published_at !== 'string' ||
    !Number.isFinite(Date.parse(release.published_at))
  )
    return null;
  return {
    base,
    needsParser: !gitTest(
      ['diff', '--quiet', base, after, '--', 'pnpm-lock.yaml', 'patches/'],
      cwd
    ),
  };
}

// The checkout may predate a newer tag; never infer unreleased work from
// local refs alone. Comparing the ref object also supports annotated tags.
export function confirmPublished(tag, api) {
  const refs = api(
    'git/matching-refs/tags/venaryo-v',
    '[.[] | {name: (.ref | ltrimstr("refs/tags/")), oid: .object.sha}]'
  );
  const matching = refs.filter((ref) => ref.name === tag);
  if (
    latestServerTag(refs.map((ref) => ref.name)) !== tag ||
    matching.length !== 1 ||
    !sha.test(matching[0].oid)
  )
    return null;
  const release = api(
    'releases/tags/' + tag,
    '{tag_name,draft,prerelease,published_at}'
  );
  return { ...release, refOid: matching[0].oid };
}

function githubGet(path, jq) {
  // GET only; an API/transport failure is reported, never silently retried
  // against an older release. No credentials are passed to dependency scripts.
  return JSON.parse(
    execFileSync(
      'gh',
      [
        'api',
        '--hostname',
        'github.com',
        '--method',
        'GET',
        'repos/isyuricunha/Venaryo/' + path,
        '--jq',
        jq,
      ],
      { encoding: 'utf8', timeout: 15_000 }
    )
  );
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const [before, after] = process.argv.slice(2);
  const plan = catchupPlan(before, after, process.cwd(), (tag) =>
    confirmPublished(tag, githubGet)
  );
  if (plan) {
    console.log('base=' + plan.base);
    console.log('needs_parser=' + plan.needsParser);
  }
}
