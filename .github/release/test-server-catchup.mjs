import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  catchupPlan,
  catchupEligible,
  confirmPublished,
} from './server-catchup.mjs';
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
const carry = (before, after, read = readRelease) =>
  catchupEligible(before, after, cwd, read);
try {
  git('init', '-qb', 'Venaryo');
  write('.git/info/exclude', '/bin/\n');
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
  assert.deepEqual(catchupPlan(pending, repaired, cwd), {
    tag,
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
  const cli = (mode, before, after) =>
    execFileSync(
      process.execPath,
      [
        fileURLToPath(new URL('./server-catchup.mjs', import.meta.url)),
        mode,
        before,
        after,
      ],
      {
        cwd,
        env: { ...env, PATH: bin + ':' + env.PATH },
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );
  assert.equal(
    cli('plan', pending, repaired),
    'base=' + base + '\nneeds_parser=false\n'
  );
  assert.equal(cli('verify', pending, repaired), 'eligible=true\n');
  // Remote API outage: planning must still succeed. Local net classification
  // must precede any API calls at the real CLI entry point.
  writeFileSync(join(bin, 'gh'), '#!/bin/sh\nexit 97\n', { mode: 0o700 });
  assert.equal(
    cli('plan', pending, repaired),
    'base=' + base + '\nneeds_parser=false\n'
  );
  assert.throws(
    () => cli('verify', pending, repaired),
    (error) => error.status === 1
  );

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
  assert.equal(
    carry(reverted, afterRevert, noLookup),
    false,
    'no net runtime remains'
  );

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
  assert.equal(
    carry(clean, clean2, noLookup),
    false,
    'true test-only since last stable'
  );
  assert.equal(
    cli('plan', clean, clean2),
    'base=' + base + '\nneeds_parser=false\n'
  );
  assert.equal(cli('verify', clean, clean2), 'eligible=false\n');
  assert.equal(cli('verify', reverted, afterRevert), 'eligible=false\n');
  rmSync(bin, { recursive: true, force: true });
  assert.equal(carry(repaired, clean2, noLookup), false, 'force-diverged push');

  git('switch', '-q', 'Venaryo');
  write('pnpm-lock.yaml', 'lockfileVersion: "9.0"\nimporters: {}\n');
  const lock = save('build: pin dependencies');
  write('packages/server/src/runtime.test.ts', 'after lock\n');
  const lockRepair = save('test: harness after lock');
  assert.deepEqual(catchupPlan(lock, lockRepair, cwd), {
    tag,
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
  // Exercise the actual pinned dependency projection in a range whose
  // current push is tests-only, but whose earlier change touched the lock.
  const actualLock = readFileSync(
    new URL('../../pnpm-lock.yaml', import.meta.url),
    'utf8'
  );
  const { load, dump } = createRequire(import.meta.url)('js-yaml');
  write('pnpm-lock.yaml', actualLock);
  const lockBase = save('fix: release the current workspace lock');
  git('tag', tag, lockBase);
  published.refOid = git('rev-parse', 'refs/tags/' + tag);
  const amended = load(actualLock);
  amended.importers['packages/docs'].devDependencies = {
    ...amended.importers['packages/docs'].devDependencies,
    'fixture-docs-only': { specifier: '^1', version: '1.0.0' },
  };
  amended.snapshots['fixture-docs-only@1.0.0'] = {};
  amended.packages['fixture-docs-only@1.0.0'] = {
    resolution: { integrity: 'docs-only' },
  };
  write('pnpm-lock.yaml', dump(amended));
  const docsLock = save('docs: pin a docs-only dependency');
  write('packages/server/src/runtime.test.ts', 'test after docs lock\n');
  const docsRepair = save('test: adjust the harness');
  assert.equal(changed('server', lockBase, docsRepair, cwd), false);
  assert.deepEqual(catchupPlan(docsLock, docsRepair, cwd), {
    tag,
    base: lockBase,
    needsParser: true,
  });
  assert.equal(
    carry(docsLock, docsRepair, noLookup),
    false,
    'docs-only lock projection never reaches the release API'
  );

  amended.importers['packages/server'].dependencies['fixture-server-only'] = {
    specifier: '^1',
    version: '1.0.0',
  };
  amended.snapshots['fixture-server-only@1.0.0'] = {};
  amended.packages['fixture-server-only@1.0.0'] = {
    resolution: { integrity: 'server-only' },
  };
  write('pnpm-lock.yaml', dump(amended));
  const realDependency = save('fix: pin a server runtime dependency');
  write('packages/server/src/runtime.test.ts', 'test after backend lock\n');
  const dependencyRepair = save('test: adjust the dependency harness');
  assert.deepEqual(catchupPlan(realDependency, dependencyRepair, cwd), {
    tag,
    base: lockBase,
    needsParser: true,
  });
  assert.equal(carry(realDependency, dependencyRepair), true);

  // Source catalog reordering and changed reference comments must not cause
  // another native release, but server validation and catch-up remain available.
  const source = 'packages/web/src/locales/en-GB.po';
  const header =
    'msgid ""\nmsgstr ""\n"Content-Type: text/plain; charset=utf-8\\n"\n"X-Generator: @lingui/cli\\n"';
  const one = '#: src/app/one.tsx\nmsgid "One"\nmsgstr "One"';
  const two = '#: src/app/two.tsx\nmsgid "Two"\nmsgstr "Two"';
  const catalog = (a, b) => [header, a, b].join('\n\n') + '\n';
  write(source, catalog(one, two));
  const catalogPending = save('fix(web): change a message');
  write(source, catalog(two, one.replace('one.tsx', 'renamed.tsx')));
  const catalogRepair = save('chore(i18n): reconcile source metadata');
  assert.equal(changed('server', catalogPending, catalogRepair, cwd), false);
  assert.equal(
    changed('server-validation', catalogPending, catalogRepair, cwd),
    true
  );
  assert.equal(
    changed('container-validation', catalogPending, catalogRepair, cwd),
    false
  );
  assert.equal(changed('desktop', catalogPending, catalogRepair, cwd), false);
  assert.equal(changed('android', catalogPending, catalogRepair, cwd), false);
  assert.equal(
    carry(catalogPending, catalogRepair),
    true,
    'Pending real server work must catch up'
  );

  git('tag', '-d', tag);
  git('tag', tag, catalogRepair);
  published.refOid = git('rev-parse', 'refs/tags/' + tag);
  write(source, catalog(one, two));
  const metadataOnly = save('chore(i18n): rearrange existing entries');
  assert.equal(carry(catalogRepair, metadataOnly, noLookup), false);
  write(
    'packages/server/src/runtime.test.ts',
    'unrelated test after metadata\n'
  );
  const metadataTest = save('test: do not release metadata-only changes');
  assert.equal(carry(metadataOnly, metadataTest, noLookup), false);
  console.log(
    'PASS guarded server catch-up: release metadata, native isolation, net changes, CLI, dependencies and ancestry'
  );
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
