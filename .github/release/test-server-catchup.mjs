import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { catchupPlan, confirmPublished } from './server-catchup.mjs';
import { changed } from './scope.mjs';

const cwd = mkdtempSync(join(tmpdir(), 'venaryo-catchup-'));
const env = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Fixture',
  GIT_COMMITTER_NAME: 'Fixture',
  GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
  GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
};
const git = (...args) =>
  execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
function write(file, body) {
  mkdirSync(dirname(join(cwd, file)), { recursive: true });
  writeFileSync(join(cwd, file), body);
}
function save(message) {
  git('add', '--all');
  git('commit', '-qm', message);
  return git('rev-parse', 'HEAD');
}
const tag = 'venaryo-v1.10.2';
const published = {
  tag_name: tag,
  draft: false,
  prerelease: false,
  published_at: '2026-01-01T00:00:00Z',
};
const readRelease = (requested) => {
  assert.equal(requested, tag);
  return published;
};
const noLookup = () => assert.fail('Unexpected release API lookup');
const carry = (before, after, read = readRelease) => {
  const plan = catchupPlan(before, after, cwd, read);
  return plan !== null && changed('server', plan.base, after, cwd);
};
try {
  git('init', '-qb', 'Venaryo');
  write('packages/server/src/runtime.ts', 'baseline\n');
  const base = save('feat: first runtime');
  git('tag', 'venaryo-v1.9.99', base);
  git('tag', '-a', tag, '-m', 'published baseline', base);
  published.refOid = git('rev-parse', 'refs/tags/' + tag);
  write('packages/server/src/runtime.ts', 'pending fix\n');
  const pending = save('fix: repair runtime');
  // These tags are newer, but none is the last stable server release.
  git('tag', 'venaryo-v2.0.0-rc.1', pending);
  git('tag', 'venaryo-v1.10.2.20260102000000-android-v0.1.99', pending);
  git('tag', 'venaryo-v02.0.0', pending);
  write('packages/server/src/runtime.test.ts', 'test repair\n');
  const repaired = save(
    'test: fix harness after failed or canceled validation'
  );
  assert.equal(changed('server', pending, repaired, cwd), false);
  assert.equal(changed('server-validation', pending, repaired, cwd), true);
  assert.equal(changed('desktop', pending, repaired, cwd), false);
  assert.equal(changed('android', pending, repaired, cwd), false);
  assert.deepEqual(catchupPlan(pending, repaired, cwd, readRelease), {
    base,
    needsParser: false,
  });
  assert.equal(carry(pending, repaired), true);
  assert.equal(
    carry(base, pending, noLookup),
    false,
    'normal runtime uses the exact push path'
  );
  for (const override of [
    { refOid: pending },
    { draft: true },
    { prerelease: true },
    { published_at: null },
    { published_at: 'invalid' },
    { tag_name: 'android' },
    { prerelease: undefined },
  ])
    assert.equal(
      carry(pending, repaired, () => ({ ...published, ...override })),
      false
    );
  assert.equal(
    carry(pending, repaired, () => null),
    false
  );
  assert.throws(
    () =>
      carry(pending, repaired, () => {
        throw new Error('API unavailable');
      }),
    /API unavailable/
  );
  assert.equal(carry('0'.repeat(40), repaired, noLookup), false);
  assert.equal(carry(repaired, repaired, noLookup), false);
  assert.throws(() => carry('bad', repaired, noLookup), /Invalid catch-up/);

  // Run the actual workflow entry point, with only a local read-only fixture.
  const bin = join(cwd, 'bin');
  mkdirSync(bin);
  const refs = [{ name: tag, oid: published.refOid }];
  const metadata = (listed) =>
    confirmPublished(tag, (path) =>
      path.startsWith('git/') ? listed : published
    );
  assert.equal(
    metadata([...refs, { name: 'venaryo-v2.0.0', oid: pending }]),
    null,
    'newer stable remote tag missing from this checkout'
  );
  assert.equal(metadata([]), null, 'stable local tag missing remotely');
  assert.equal(metadata([...refs, ...refs]), null, 'ambiguous remote refs');
  assert.equal(
    metadata([{ name: tag, oid: 'not a SHA' }]),
    null,
    'invalid remote object'
  );
  assert.equal(metadata(refs).refOid, published.refOid);
  writeFileSync(
    join(bin, 'gh'),
    [
      '#!/bin/sh',
      '[ "$1" = api ] && [ "$5" = GET ] || exit 1',
      'case "$6" in',
      'repos/isyuricunha/Venaryo/git/matching-refs/tags/venaryo-v) printf "%s" ' +
        "'" +
        JSON.stringify(refs) +
        "'" +
        ';;',
      'repos/isyuricunha/Venaryo/releases/tags/' +
        tag +
        ') printf "%s" ' +
        "'" +
        JSON.stringify(published) +
        "'" +
        ';;',
      '*) exit 1;;',
      'esac',
      '',
    ].join('\n'),
    { mode: 0o700 }
  );
  const cli = execFileSync(
    process.execPath,
    [
      fileURLToPath(new URL('./server-catchup.mjs', import.meta.url)),
      pending,
      repaired,
    ],
    { cwd, env: { ...env, PATH: bin + ':' + env.PATH }, encoding: 'utf8' }
  );
  assert.equal(cli, 'base=' + base + '\nneeds_parser=false\n');
  rmSync(bin, { recursive: true, force: true });

  write('packages/desktop/app.rs', 'native only\n');
  const native = save('fix: desktop');
  assert.equal(carry(repaired, native, noLookup), false);
  write('docs/guide.md', 'docs\n');
  const docs = save('docs: guide');
  assert.equal(carry(native, docs, noLookup), false);
  write('packages/android/Main.kt', 'native\n');
  write('packages/server/src/runtime.test.ts', 'new tests\n');
  const mixed = save('fix: android and validation');
  assert.equal(carry(docs, mixed, noLookup), false);
  write('packages/server/src/runtime.ts', 'baseline\n');
  const reverted = save('revert: unshipped runtime change');
  write('packages/server/src/runtime.test.ts', 'after revert\n');
  const afterRevert = save('test: repair unrelated harness');
  assert.equal(carry(reverted, afterRevert), false, 'no net runtime remains');

  git('switch', '-qc', 'clean', base);
  write('packages/server/src/runtime.test.ts', 'first test\n');
  const clean = save('test: first test');
  assert.equal(
    carry(base, clean, noLookup),
    false,
    'last stable already equals previous tip'
  );
  write('packages/server/src/runtime.test.ts', 'more tests\n');
  const clean2 = save('test: second test');
  assert.equal(carry(clean, clean2), false, 'true test-only since last stable');
  assert.equal(carry(repaired, clean2, noLookup), false, 'force-diverged push');

  git('switch', '-q', 'Venaryo');
  write('pnpm-lock.yaml', 'lockfileVersion: "9.0"\nimporters: {}\n');
  const lock = save('build: pin dependencies');
  write('packages/server/src/runtime.test.ts', 'after lock\n');
  const lockRepair = save('test: harness after lock');
  assert.deepEqual(catchupPlan(lock, lockRepair, cwd, readRelease), {
    base,
    needsParser: true,
  });
  // If a newer exact stable tag exists on an unrelated branch, never silently
  // choose the earlier one; if bootstrap has no tag, never use the fork root.
  git('tag', 'venaryo-v9.0.0', clean2);
  assert.equal(
    carry(lock, lockRepair, noLookup),
    false,
    'unrelated release history'
  );
  for (const name of ['venaryo-v9.0.0', tag, 'venaryo-v1.9.99'])
    git('tag', '-d', name);
  assert.equal(carry(lock, lockRepair, noLookup), false, 'no usable baseline');
  console.log(
    'PASS guarded server catch-up: release metadata, native isolation, net changes, CLI, dependencies and ancestry'
  );
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
