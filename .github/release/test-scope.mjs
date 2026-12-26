import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  renameSync,
  rmSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { changed } from './scope.mjs';

const cwd = mkdtempSync(path.join(os.tmpdir(), 'venaryo-release-paths-'));
const env = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Fixture',
  GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
  GIT_COMMITTER_NAME: 'Fixture',
  GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
};
const git = (...args) =>
  execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
function write(file, content = file) {
  mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
  writeFileSync(path.join(cwd, file), content);
}
function commit() {
  git('add', '--all');
  git('commit', '-qm', 'fixture');
  return git('rev-parse', 'HEAD');
}
const check = (before, after, expected) =>
  assert.deepEqual(
    ['server', 'desktop', 'android'].map((scope) =>
      changed(scope, before, after, cwd)
    ),
    expected
  );
try {
  git('init', '-qb', 'Venaryo');
  write('README.md');
  let before = commit();
  write('packages/desktop/app.rs');
  let after = commit();
  check(before, after, [false, true, false]);
  before = after;
  write('packages/android/Main.kt');
  after = commit();
  check(before, after, [false, false, true]);
  check(before, before, [false, false, false]);
  before = after;
  write('packages/desktop/local.md');
  after = commit();
  check(before, after, [false, false, false]);
  before = after;
  for (const file of [
    '.github/release/check-app-feed.py',
    '.github/release/app-version.sh',
    '.github/release/scope.mjs',
    '.github/release/test-app-feed.py',
    '.github/release/test-app-workflows.mjs',
    '.github/release/test-dry-run.mjs',
    '.github/scripts/test-venaryo-release.py',
    '.github/workflows/desktop-release.yml',
    '.github/workflows/android-release.yml',
    '.github/workflows/venaryo-app-release.yml',
    '.github/workflows/venaryo-release-infrastructure.yml',
    '.github/workflows/venaryo-product-scope.yml',
    '.github/workflows/venaryo-desktop-auth-check.yml',
    'packages/android/scripts/test-release-feed.py',
    'packages/desktop/scripts/test-release-publication.py',
    'packages/desktop/scripts/test-discord-macos.py',
  ]) {
    write(file);
    after = commit();
    check(before, after, [false, false, false]);
    assert.equal(changed('release-infrastructure', before, after, cwd), true);
    before = after;
  }
  write('.github/workflows/desktop-check.yml');
  after = commit();
  check(before, after, [false, false, false]);
  before = after;
  for (const file of [
    'packages/core/src.ts',
    'packages/web/ui.ts',
    'pnpm-lock.yaml',
    'packages/server/server.ts',
  ]) {
    write(file);
    after = commit();
    check(before, after, [true, false, false]);
    before = after;
  }
  write('packages/android/feature.kt');
  write('packages/server/feature.ts');
  after = commit();
  check(before, after, [true, false, true]);
  before = after;
  renameSync(
    path.join(cwd, 'packages/android/feature.kt'),
    path.join(cwd, 'packages/desktop/file\nnewline')
  );
  after = commit();
  check(before, after, [false, true, true]);
  before = after;
  write('.github/workflows/desktop-build.yml');
  write('.github/workflows/android-release.yml', 'orchestration update');
  after = commit();
  check(before, after, [false, true, false]);
  assert.equal(changed('release-infrastructure', before, after, cwd), true);
  before = after;
  write('.github/workflows/android-build.yml');
  write('packages/desktop/scripts/make-app-macos.sh');
  write('.github/release/app-version.sh', 'sequence update');
  after = commit();
  check(before, after, [false, true, true]);
  before = after;
  write('packages/desktop/scripts/release-publication.py');
  after = commit();
  check(before, after, [false, true, false]);
  before = after;
  write('packages/android/scripts/verify-release-feed.py');
  after = commit();
  check(before, after, [false, false, true]);
  before = after;
  for (let i = 0; i < 3010; i++) write('packages/android/bulk/' + i);
  write('packages/server/zz-last.ts');
  after = commit();
  check(before, after, [true, false, true]);
  check('0'.repeat(40), after, [false, false, false]);
  assert.throws(() => changed('server', 'f'.repeat(40), after, cwd));
  assert.throws(() => changed('server', 'HEAD^', after, cwd));
  console.log(
    'PASS exact product scopes: native, server, shared, docs, mixed, moves, >3000 files, missing revisions'
  );
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
