import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  renameSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { changed, owns } from './scope.mjs';
import { tvLockProjection } from './web-lock.mjs';

const { load } = createRequire(import.meta.url)('js-yaml');
const read = (file) => readFileSync(new URL(file, import.meta.url), 'utf8');
const workflow = (name) => load(read('../workflows/' + name + '.yml'));
const [check, build, release] = ['check', 'build', 'release'].map((n) =>
  workflow('smart-tv-' + n)
);
const products = [
  'webos',
  'tizen',
  'roku',
  'android-tv',
  'server',
  'desktop',
  'android',
];
const tv = products.slice(0, 4);
const allWeb = ['webos', 'tizen', 'android-tv', 'server', 'desktop', 'android'];
let cases = 0;
function ownership(file, expected) {
  assert.deepEqual(
    products.filter((scope) => owns(scope, file)),
    expected,
    file
  );
  cases++;
}
for (const file of [
  'packages/smart-tv/webos/appinfo.json',
  'packages/smart-tv/webos-service/services.json',
])
  ownership(file, ['webos']);
ownership('packages/smart-tv/tizen/config.xml', ['tizen']);
for (const file of [
  'packages/smart-tv/boot.js',
  'packages/smart-tv/scripts/build.mjs',
  'packages/smart-tv/package.json',
])
  ownership(file, ['webos', 'tizen']);
for (const file of [
  'packages/roku/source/main.brs',
  'packages/roku/manifest',
  'packages/roku/tools/validation/package-lock.json',
])
  ownership(file, ['roku']);
for (const file of [
  '.github/workflows/smart-tv-build.yml',
  '.github/workflows/smart-tv-release.yml',
  '.github/release/tv-packages.py',
])
  ownership(file, tv);
for (const file of [
  'packages/smart-tv/README.md',
  'packages/smart-tv/web-app.lock',
  'packages/roku/README.md',
  'packages/docs/content/docs/apps/smart-tv.mdx',
])
  ownership(file, []);
for (const file of [
  'packages/web/src/app/settings/about.tsx',
  'packages/web/src/styles.css',
  'packages/web/src/lib/hosts/tizen/player.ts',
  'packages/web/src/components/tv/sign-in.tsx',
  'packages/ui/src/tv-button.tsx',
])
  ownership(file, allWeb);
ownership('packages/web/scripts/smart-tv-signin.mjs', ['webos', 'tizen']);
ownership('packages/web/licenses-plugin.test.ts', ['webos', 'tizen']);
ownership('packages/web/src/lib/hosts/tizen/avplay-session.test.ts', ['tizen']);
ownership('packages/web/src/lib/hosts/webos/service.test.ts', ['webos']);
ownership('demo/package-lock.json', ['webos', 'tizen']);
ownership('packages/server/src/main.ts', ['server']);
ownership('packages/desktop/app/src/main.rs', ['desktop']);
ownership('packages/android/app/src/main/AndroidManifest.xml', [
  'android-tv',
  'android',
]);
ownership('packages/android/app/src/tv/AndroidManifest.xml', ['android-tv']);
ownership('packages/android/app/src/testTv/kotlin/Test.kt', ['android-tv']);
ownership(
  'packages/android/app/src/main/kotlin/io/github/viren070/aiostreams/TvUpdateFeed.kt',
  ['android-tv']
);
assert.equal(
  owns('tv-release', 'packages/android/app/src/tv/AndroidManifest.xml'),
  true
);
assert.equal(
  owns('tv-release', 'packages/android/app/src/testTv/kotlin/Test.kt'),
  false
);

const cwd = mkdtempSync(path.join(tmpdir(), 'venaryo-tv-routing-'));
const env = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
};
const git = (...args) =>
  execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
const write = (file, content) => {
  mkdirSync(path.join(cwd, path.dirname(file)), { recursive: true });
  writeFileSync(path.join(cwd, file), content);
};
const commit = () => {
  git('add', '-A');
  git('commit', '-qm', 'fixture');
  return git('rev-parse', 'HEAD');
};
const compare = (old, now, expected) => {
  assert.deepEqual(
    products.filter((p) => changed(p, old, now, cwd)),
    expected
  );
  cases++;
};
try {
  git('init', '-qb', 'Venaryo');
  write('packages/smart-tv/tizen/old.js', 'moved');
  let base = commit();
  mkdirSync(path.join(cwd, 'packages/roku/source'), { recursive: true });
  renameSync(
    path.join(cwd, 'packages/smart-tv/tizen/old.js'),
    path.join(cwd, 'packages/roku/source/new.brs')
  );
  let next = commit();
  compare(base, next, ['tizen', 'roku']);
  base = next;
  for (let i = 0; i < 315; i++) write('docs/fixture' + i + '.md', 'example');
  write('packages/roku/components/Scene.xml', '<component/>');
  next = commit();
  compare(base, next, ['roku']);
  const lock = {
    lockfileVersion: '9.0',
    importers: {},
    snapshots: {},
    packages: {},
  };
  for (const root of [
    '.',
    'packages/server',
    'packages/core',
    'packages/frontend',
    'packages/ui',
    'packages/web',
    'packages/smart-tv',
  ])
    lock.importers[root] = {};
  function setLock() {
    write('pnpm-lock.yaml', JSON.stringify(lock));
    return commit();
  }
  base = setLock();
  lock.importers['packages/smart-tv'].devDependencies = {
    packtool: { specifier: '1', version: '1.0.0' },
  };
  lock.snapshots['packtool@1.0.0'] = {};
  lock.packages['packtool@1.0.0'] = { resolution: { integrity: 'fixture' } };
  next = setLock();
  compare(base, next, ['webos', 'tizen']);
  // Updating only the minimum TV versions allocates the common floor while
  // remaining isolated from the server, Android and Desktop release scopes.
  write('packages/smart-tv/package.json', JSON.stringify({ version: '0.1.0' }));
  write(
    'packages/roku/manifest',
    'major_version=0\nminor_version=1\nbuild_version=0\n'
  );
  base = commit();
  write('packages/smart-tv/package.json', JSON.stringify({ version: '1.0.0' }));
  write(
    'packages/roku/manifest',
    'major_version=1\nminor_version=0\nbuild_version=0\n'
  );
  next = commit();
  compare(base, next, ['webos', 'tizen', 'roku']);
  assert.equal(changed('tv-release', base, next, cwd), true);
  const actual = tvLockProjection(read('../../pnpm-lock.yaml'));
  assert.ok(
    Object.keys(actual.snapshots).some((name) =>
      name.startsWith('@webos-tools/cli@')
    )
  );
  assert.ok(
    Object.keys(actual.snapshots).some((name) => name.startsWith('hls.js@'))
  );
} finally {
  rmSync(cwd, { recursive: true, force: true });
}

assert.deepEqual(Object.keys(check.on).sort(), [
  'pull_request',
  'push',
  'workflow_dispatch',
]);
assert.deepEqual(check.on.push.branches, ['Venaryo']);
assert.deepEqual(check.on.pull_request.branches, ['Venaryo']);
assert.equal(check.on.push.paths, undefined);
assert.equal(check.permissions.contents, 'read');
assert.equal(build.permissions.contents, 'read');
assert.deepEqual(Object.keys(build.on), ['workflow_call']);
assert.deepEqual(Object.keys(build.on.workflow_call.inputs), [
  ...tv,
  'version',
]);
assert.equal(check.jobs.build.uses, './.github/workflows/smart-tv-build.yml');
assert.equal(check.jobs.build.needs, 'scope');
for (const platform of tv) {
  assert.ok(
    check.jobs.build.with[platform].includes('needs.scope.outputs.' + platform)
  );
  assert.deepEqual(build.on.workflow_call.inputs[platform], {
    type: 'boolean',
    default: false,
  });
}
const uploads = Object.values(build.jobs)
  .flatMap((j) => j.steps)
  .filter((s) => s.uses?.startsWith('actions/upload-artifact@'));
assert.deepEqual(
  uploads.map((s) => s.with.name.split('$')[0]).sort(),
  tv.map((p) => 'venaryo-' + p).sort()
);
for (const platform of tv) {
  const key = platform + '-artifact-id';
  const job = ['roku', 'android-tv'].includes(platform) ? platform : 'smart-tv';
  const upload = uploads.find((s) => s.id === platform + '-artifact');
  assert.equal(
    build.on.workflow_call.outputs[key].value,
    '$' + '{{ jobs.' + job + '.outputs.' + key + ' }}'
  );
  assert.equal(
    build.jobs[job].outputs[key],
    '$' + '{{ steps.' + upload.id + '.outputs.artifact-id }}'
  );
  assert.ok(upload.with.name.includes('github.run_attempt'));
  assert.ok(
    upload.with.name.includes("format('-attempt-{0}', github.run_attempt)")
  );
  assert.equal(
    upload.with.overwrite,
    undefined,
    'do not replace the prior attempt'
  );
  assert.equal(upload.with.path, 'tv-artifacts/' + platform + '/');
}
assert.ok(
  uploads.every(
    (s) =>
      s.with['if-no-files-found'] === 'error' && s.with['retention-days'] === 14
  )
);
for (const job of [check.jobs.scope, ...Object.values(build.jobs)]) {
  assert.equal(job.permissions, undefined);
  assert.ok(
    !job.steps.some(
      (s) =>
        s.env?.GH_TOKEN ||
        s.env?.GITHUB_TOKEN ||
        /gh release|git push/.test(s.run ?? '')
    )
  );
}
assert.deepEqual(Object.keys(release.on).sort(), ['push', 'workflow_dispatch']);
assert.deepEqual(release.on.push.branches, ['Venaryo']);
assert.equal(release.permissions.contents, 'read');
assert.equal(release.concurrency.group, 'venaryo-tv-release');
assert.equal(release.concurrency.queue, 'max');
assert.match(release.jobs.plan.if, /github\.repository_id == '1486835197'/);
assert.match(release.jobs.plan.if, /github\.ref == 'refs\/heads\/Venaryo'/);
assert.equal(release.jobs.build.needs, 'plan');
assert.deepEqual(
  Object.keys(release.jobs.build.secrets).sort(),
  [
    'ANDROID_KEYSTORE_BASE64',
    'ANDROID_KEYSTORE_PASSWORD',
    'ANDROID_KEY_ALIAS',
    'ANDROID_KEY_PASSWORD',
  ].sort()
);
for (const [name, value] of Object.entries(release.jobs.build.secrets))
  assert.equal(value, '$' + '{{ secrets.' + name + ' }}');
assert.equal(check.jobs.build.secrets, undefined);
assert.equal(
  uploads.find((s) => s.id === 'android-tv-artifact').if,
  "inputs.version != ''"
);
assert.equal(release.jobs.build.uses, check.jobs.build.uses);
assert.deepEqual(release.jobs.build.with, {
  webos: true,
  tizen: true,
  roku: true,
  'android-tv': true,
  version: '$' + '{{ needs.plan.outputs.version }}',
});
assert.deepEqual(release.jobs.publish.needs, ['plan', 'build']);
assert.equal(release.jobs.build.if, "needs.plan.outputs.version != ''");
assert.equal(release.jobs.publish.if, "needs.plan.outputs.version != ''");
assert.deepEqual(release.jobs.publish.permissions, { contents: 'write' });
assert.equal(release.jobs.plan.permissions, undefined);
const downloads = release.jobs.publish.steps.filter((s) =>
  s.uses?.startsWith('actions/download-artifact@')
);
assert.equal(downloads.length, 4);
const immutable = release.jobs.publish.steps.find((s) => s.id === 'immutable');
assert.ok(immutable.run.includes('tv-packages.py select-artifacts'));
for (const platform of tv) {
  const download = downloads.find(
    (s) => s.with.path === 'tv-release/' + platform
  );
  assert.equal(download.with.name, undefined);
  assert.equal(
    download.with['artifact-ids'],
    '$' + '{{ steps.immutable.outputs.' + platform + ' }}'
  );
  assert.equal(download.with['digest-mismatch'], 'error');
  assert.equal(download.with['run-id'], undefined);
  assert.equal(download.with['github-token'], undefined);
  assert.equal(
    immutable.env[platform.toUpperCase().replaceAll('-', '_') + '_ID'],
    '$' + '{{ needs.build.outputs.' + platform + '-artifact-id }}'
  );
  assert.equal(
    release.jobs.publish.steps.at(-1).env[
      platform.toUpperCase().replaceAll('-', '_') + '_ID'
    ],
    '$' + '{{ steps.immutable.outputs.' + platform + ' }}'
  );
}
assert.ok(
  release.jobs.publish.steps
    .at(-1)
    .run.includes('tv-packages.py publish "$VERSION" tv-release tv-published')
);
for (const file of [
  'packages/smart-tv/tizen/config.xml',
  'packages/smart-tv/scripts/build.mjs',
  'packages/roku/components/Domain.brs',
  'packages/roku/tools/package.py',
  'packages/web/src/components/tv/sign-in.tsx',
  'packages/web/src/app/settings/about.tsx',
])
  assert.ok(owns('tv-release', file), file);
for (const file of [
  'packages/roku/tools/validation/validate.cjs',
  'packages/roku/tests/Spec.brs',
  'packages/smart-tv/tests/package.test.mjs',
  'packages/web/licenses-plugin.test.ts',
  'packages/web/scripts/smart-tv-signin.mjs',
  'packages/smart-tv/web-app.lock',
  'packages/server/src/main.ts',
  'packages/android/app/src/test/kotlin/Test.kt',
  '.github/workflows/smart-tv-release.yml',
  'packages/docs/content/docs/apps/smart-tv.mdx',
])
  assert.equal(owns('tv-release', file), false, file);
console.log(
  'Grouped TV build/release graph, validation-only isolation, and ' +
    cases +
    ' native/shared git-scope scenarios passed.'
);
