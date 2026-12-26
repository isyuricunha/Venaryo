import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { changed } from './scope.mjs';
import { webLockProjection, serverLockProjection } from './web-lock.mjs';

const { load, dump } = createRequire(import.meta.url)('js-yaml');
const actual = readFileSync(
  new URL('../../pnpm-lock.yaml', import.meta.url),
  'utf8'
);
const workspace = readFileSync(
  new URL('../../pnpm-workspace.yaml', import.meta.url),
  'utf8'
);
const projection = webLockProjection(actual);
const serverProjection = serverLockProjection(actual);
assert.ok(
  Object.keys(serverProjection.snapshots).some((key) => key.startsWith('pg@'))
);
assert.ok(
  !Object.keys(serverProjection.snapshots).some((key) =>
    key.startsWith('fumadocs-core@')
  )
);

// Guard the narrow core runtime exception: these modules currently have
// no external npm dependencies. A future import needs an explicit review
// of the scope/dependency closure rather than silently missing app releases.
for (const file of [
  'languages.ts',
  'language-list.ts',
  'http/header-presets.ts',
]) {
  const source = readFileSync(
    new URL('../../packages/core/src/utils/' + file, import.meta.url),
    'utf8'
  );
  const imports = [
    ...source.matchAll(
      /\bfrom\s+['"]([^'"]+)['"]|\bimport\s*(?:\(\s*)?['"]([^'"]+)['"]/g
    ),
  ].map((match) => match[1] ?? match[2]);
  assert.deepEqual(
    imports,
    file === 'languages.ts' ? ['./language-list.js'] : []
  );
}
assert.ok(
  Object.keys(projection.snapshots).some((key) => key.startsWith('hls.js@'))
);
assert.ok(
  !Object.keys(projection.snapshots).some((key) => key.startsWith('pg@'))
);
assert.ok(
  !Object.keys(projection.snapshots).some((key) => key.startsWith('stremthru@'))
);
assert.ok(
  Object.keys(projection.patches).some((key) =>
    key.startsWith('@radix-ui/react-select@')
  )
);
assert.ok(!Object.hasOwn(projection.patches, 'stremthru'));

const cwd = mkdtempSync(path.join(os.tmpdir(), 'venaryo-web-lock-scope-'));
const env = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Fixture',
  GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
  GIT_COMMITTER_NAME: 'Fixture',
  GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
};
const git = (...args) =>
  execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
const write = (name, body) => {
  mkdirSync(path.dirname(path.join(cwd, name)), { recursive: true });
  writeFileSync(path.join(cwd, name), body);
};
const commit = () => {
  git('add', '--all');
  git('commit', '-qm', 'fixture');
  return git('rev-parse', 'HEAD');
};
const check = (before, after, expected) =>
  assert.deepEqual(
    ['server', 'desktop', 'android'].map((product) =>
      changed(product, before, after, cwd)
    ),
    expected
  );

try {
  git('init', '-qb', 'Venaryo');
  write('pnpm-lock.yaml', actual);
  write('pnpm-workspace.yaml', workspace);
  write(
    'package.json',
    JSON.stringify({ packageManager: 'pnpm@11', scripts: { build: 'server' } })
  );
  write(
    'packages/core/package.json',
    JSON.stringify({
      name: '@aiostreams/core',
      type: 'module',
      dependencies: { pg: '^8' },
    })
  );
  let before = commit();
  function mutate(fn, expected) {
    const lock = load(actual);
    fn(lock);
    write('pnpm-lock.yaml', dump(lock));
    const after = commit();
    check(before, after, expected);
    assert.equal(changed('server-validation', before, after, cwd), true);
    write('pnpm-lock.yaml', actual);
    before = commit();
  }
  mutate(
    (lock) => {
      lock.importers['packages/server'].dependencies['backend-only'] = {
        specifier: '^1',
        version: '1.0.0',
      };
      lock.snapshots['backend-only@1.0.0'] = {};
      lock.packages['backend-only@1.0.0'] = {
        resolution: { integrity: 'backend-fixture' },
      };
    },
    [true, false, false]
  );
  mutate(
    (lock) => {
      lock.packages[
        Object.keys(lock.packages).find((key) => key.startsWith('pg@'))
      ].resolution = { integrity: 'backend-only' };
    },
    [true, false, false]
  );
  mutate(
    (lock) => {
      lock.patchedDependencies.stremthru = 'changed-backend-patch';
    },
    [true, false, false]
  );
  mutate(
    (lock) => {
      lock.importers['packages/web'].devDependencies['hls.js'].specifier =
        '^99';
    },
    [true, true, true]
  );
  mutate(
    (lock) => {
      const key = Object.keys(projection.snapshots).find((key) =>
        key.includes('(')
      );
      lock.snapshots[key].fixtureChange = true;
    },
    [true, true, true]
  );
  mutate(
    (lock) => {
      const key = Object.keys(projection.packages).find((key) =>
        key.startsWith('hls.js@')
      );
      lock.packages[key].resolution = { integrity: 'changed-runtime' };
    },
    [true, true, true]
  );
  mutate(
    (lock) => {
      lock.patchedDependencies[Object.keys(projection.patches)[0]] =
        'changed-shared-patch';
    },
    [true, true, true]
  );
  mutate(
    (lock) => {
      const key = Object.keys(projection.snapshots)[0];
      lock.snapshots[key].optionalDependencies = {
        ...lock.snapshots[key].optionalDependencies,
        'fixture-web-optional': '1.0.0',
      };
      lock.snapshots['fixture-web-optional@1.0.0'] = {};
      lock.packages['fixture-web-optional@1.0.0'] = {
        resolution: { integrity: 'optional' },
      };
    },
    [true, true, true]
  );
  mutate(
    (lock) => {
      lock.settings.autoInstallPeers = !lock.settings.autoInstallPeers;
    },
    [true, true, true]
  );
  mutate(
    (lock) => {
      lock.importers['packages/web'].devDependencies['new-build-tool'] = {
        specifier: '^1',
        version: '1.0.0',
      };
      lock.snapshots['new-build-tool@1.0.0'] = {};
      lock.packages['new-build-tool@1.0.0'] = {
        resolution: { integrity: 'new-tool' },
      };
    },
    [true, true, true]
  );
  mutate(
    (lock) => {
      lock.importers['packages/docs'].devDependencies = {
        ...lock.importers['packages/docs'].devDependencies,
        'fixture-docs-only': { specifier: '^1', version: '1.0.0' },
      };
      lock.snapshots['fixture-docs-only@1.0.0'] = {};
      lock.packages['fixture-docs-only@1.0.0'] = {
        resolution: { integrity: 'docs-only' },
      };
    },
    [false, false, false]
  );
  mutate(
    (lock) => {
      const key = Object.keys(lock.packages).find(
        (key) =>
          key.startsWith('fumadocs-core@') &&
          !Object.hasOwn(serverProjection.packages, key)
      );
      assert.ok(key);
      lock.packages[key].resolution = { integrity: 'docs-only-metadata' };
    },
    [false, false, false]
  );
  write('patches/stremthru.patch', 'backend patch');
  let after = commit();
  check(before, after, [true, false, false]);
  before = after;
  write('patches/@radix-ui__react-select@2.4.1.patch', 'UI patch');
  after = commit();
  check(before, after, [true, true, true]);
  before = after;
  write(
    'packages/core/package.json',
    JSON.stringify({
      name: '@aiostreams/core',
      type: 'module',
      dependencies: { pg: '^9' },
    })
  );
  after = commit();
  check(before, after, [true, false, false]);
  before = after;
  write(
    'packages/core/package.json',
    JSON.stringify({
      name: '@aiostreams/core',
      type: 'commonjs',
      dependencies: { pg: '^9' },
    })
  );
  after = commit();
  check(before, after, [true, true, true]);
  before = after;
  write(
    'package.json',
    JSON.stringify({
      packageManager: 'pnpm@11',
      scripts: { build: 'other server build' },
    })
  );
  after = commit();
  check(before, after, [true, false, false]);
  before = after;
  write(
    'package.json',
    JSON.stringify({
      packageManager: 'pnpm@12',
      scripts: { build: 'other server build' },
    })
  );
  after = commit();
  check(before, after, [true, true, true]);
  before = after;
  const invalid = load(actual);
  invalid.importers['packages/web'].devDependencies['missing-package'] = {
    specifier: '^1',
    version: '1.0.0',
  };
  write('pnpm-lock.yaml', dump(invalid));
  after = commit();
  assert.throws(
    () => changed('desktop', before, after, cwd),
    /Unresolved web lock/
  );
  assert.throws(
    () => changed('server', before, after, cwd),
    /Unresolved web lock/
  );
  console.log(
    'PASS actual pnpm web/UI graph, backend-only deps, peer/integrity/patch/settings/new package changes, and malformed lock refusal'
  );
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
