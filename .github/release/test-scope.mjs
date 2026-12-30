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
import { fileURLToPath } from 'node:url';
import { changed, owns } from './scope.mjs';

const localizedDocsInputs = [
  'scripts/env-docs-i18n.ts',
  'scripts/env-docs-i18n.test.ts',
  'scripts/env-docs.pt-br.json',
  'scripts/env-docs-pt-br/runtime-075-243.json',
  'packages/docs/scripts/check-doc-i18n.py',
];
for (const file of localizedDocsInputs) {
  for (const scope of [
    'server',
    'desktop',
    'android',
    'tv-release',
    'webos',
    'tizen',
    'roku',
    'android-tv',
    'server-validation',
    'container-validation',
  ]) {
    assert.equal(
      owns(scope, file),
      false,
      'Localized docs must not trigger ' + scope + ': ' + file
    );
  }
}

const infrastructureFixtures = [
  '.github/scripts/test-venaryo-discord-app-handoff.py',
  'packages/desktop/scripts/test-linux-callback.py',
  'packages/desktop/scripts/test-linux-url-integration.py',
];
for (const fixture of infrastructureFixtures) {
  for (const scope of [
    'server',
    'server-validation',
    'container-validation',
    'desktop',
    'android',
  ]) {
    assert.equal(
      owns(scope, fixture),
      false,
      'Regression fixture must not trigger ' + scope
    );
  }
  assert.equal(owns('release-infrastructure', fixture), true);
}
for (const shipped of [
  'packages/desktop/core/src/uri.rs',
  'packages/desktop/app/src/main.rs',
  'packages/desktop/scripts/make-app-linux.sh',
  'packages/desktop/linux/venaryo.desktop',
]) {
  assert.equal(
    owns('desktop', shipped),
    true,
    'Shipped native change must trigger desktop: ' + shipped
  );
  assert.equal(owns('release-infrastructure', shipped), false);
}

// Audit all checked-in Markdown, not merely the known regression examples.
// New shipped license/manual Markdown must be reviewed and added explicitly;
// ordinary documentation must never publish any of these products.
const trackedMarkdown = execFileSync(
  'git',
  ['ls-files', '-z', '--', '*.md', '*.mdx'],
  { cwd: fileURLToPath(new URL('../../', import.meta.url)), encoding: 'utf8' }
)
  .split('\0')
  .filter(Boolean);
assert.ok(trackedMarkdown.length > 0, 'Missing Markdown inventory');
for (const file of trackedMarkdown) {
  const eligible = [
    'server',
    'container-validation',
    'desktop',
    'android',
  ].filter((scope) => owns(scope, file));
  assert.deepEqual(
    eligible,
    file === 'packages/desktop/THIRD-PARTY.md' ? ['desktop'] : [],
    'Review Markdown release inputs: ' + file
  );
}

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
    '.github/release/release_index.py',
    '.github/release/test-release-index.py',
    '.github/workflows/venaryo-release-index.yml',
    '.github/release/scope.mjs',
    '.github/release/server-catchup.mjs',
    '.github/release/test-server-catchup.mjs',
    '.github/release/test-app-feed.py',
    '.github/release/test-app-workflows.mjs',
    '.github/release/test-dry-run.mjs',
    '.github/scripts/test-venaryo-release.py',
    '.github/workflows/desktop-release.yml',
    '.github/workflows/android-release.yml',
    '.github/workflows/venaryo-app-release.yml',
    '.github/workflows/venaryo-release-infrastructure.yml',
    '.github/workflows/venaryo-macos-capacity.yml',
    '.github/scripts/retry-macos-capacity.py',
    '.github/scripts/test-venaryo-macos-capacity.py',
    '.github/scripts/test-venaryo-discord-app-handoff.py',
    '.github/workflows/venaryo-product-scope.yml',
    '.github/workflows/venaryo-desktop-auth-check.yml',
    'packages/android/scripts/test-release-feed.py',
    'packages/desktop/scripts/test-release-publication.py',
    'packages/desktop/scripts/test-discord-macos.py',
    'packages/desktop/scripts/test-linux-callback.py',
    'packages/desktop/scripts/test-linux-url-integration.py',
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
  for (const file of ['packages/core/src.ts', 'packages/server/server.ts']) {
    write(file);
    after = commit();
    check(before, after, [true, false, false]);
    before = after;
  }
  for (const file of [
    'packages/web/src/app/player/page.tsx',
    'packages/web/src/locales/pt-BR.po',
    'packages/web/src/locales/messages.pot',
    'packages/web/rsbuild.config.ts',
    'packages/ui/src/button/index.tsx',
    'packages/ui/theme.css',
    'packages/core/src/utils/language-list.ts',
    'packages/core/src/utils/languages.ts',
    'packages/core/src/utils/http/header-presets.ts',
    'packages/frontend/public/logo.png',
    'packages/frontend/public/favicon.ico',
    'pnpm-workspace.yaml',
    'tsconfig.base.json',
  ]) {
    write(file);
    after = commit();
    check(before, after, [true, true, true]);
    assert.equal(changed('server-validation', before, after, cwd), true);
    before = after;
  }

  const header =
    'msgid ""\nmsgstr ""\n"Content-Type: text/plain; charset=utf-8\\n"\n"X-Generator: @lingui/cli\\n"';
  const one =
    '#. Developer note\n#: src/app/old.tsx\nmsgid "First"\nmsgstr "First"';
  const two =
    '#: src/app/second.ts\nmsgctxt "Menu"\nmsgid "Second"\nmsgstr "Second"';
  const catalog = (...entries) => [header, ...entries].join('\n\n') + '\n';
  const originalCatalog = catalog(one, two);
  const reorderedCatalog = catalog(
    two,
    one.replace('src/app/old.tsx', 'src/app/new.tsx')
  );
  for (const file of [
    'packages/web/src/locales/en-GB.po',
    'packages/web/src/locales/messages.pot',
    'packages/web/src/locales/pt-BR.po',
  ]) {
    const exempt = file !== 'packages/web/src/locales/pt-BR.po';
    write(file, originalCatalog);
    const original = commit();
    check(before, original, [true, true, true]);
    write(file, reorderedCatalog);
    const reordered = commit();
    check(original, reordered, [!exempt, !exempt, !exempt]);
    assert.equal(
      changed('container-validation', original, reordered, cwd),
      !exempt
    );
    assert.equal(
      changed('release-infrastructure', original, reordered, cwd),
      exempt
    );
    assert.equal(changed('server-validation', original, reordered, cwd), true);
    // Strict comparison keeps every non-reference character meaningful.
    for (const value of [
      catalog(one.replace('msgstr "First"', 'msgstr "Translated"'), two),
      catalog(one.replace('msgid "First"', 'msgid "Changed"'), two),
      catalog(one, two.replace('msgctxt "Menu"', 'msgctxt "List"')),
      catalog(one.replace('#. Developer note', '#. Changed note'), two),
      catalog(one.replace('#. Developer note', '#, fuzzy'), two),
      originalCatalog.replace('X-Generator: @lingui/cli', 'X-Generator: other'),
      catalog(one),
      catalog(one, two, 'msgid "Third"\nmsgstr "Third"'),
      catalog(one, two, one), // Duplicate gettext / compiled key.
      catalog(
        one,
        two,
        '#. js-lingui-explicit-id\nmsgid "syyeb9"\nmsgstr "Explicit"'
      ),
      catalog(one.replace('msgid "First"', 'msgid invalid'), two),
      catalog(one.replace('#: src/app/old.tsx', '#: malformed'), two),
      catalog(one.replace('msgid "First"', 'msgid "\\u0046irst"'), two),
      originalCatalog.replaceAll('\n', '\r\n'),
    ]) {
      write(file, value);
      const modified = commit();
      check(original, modified, [true, true, true]);
      assert.equal(
        changed('container-validation', original, modified, cwd),
        true
      );
    }
    if (exempt) {
      // Even a pure move/reference edit does not exempt malformed or ambiguous
      // files: the unchanged portions must parse and have unique effective IDs.
      for (const invalid of [
        catalog(one, two, one),
        catalog(
          one,
          two,
          '#. js-lingui-explicit-id\nmsgid "syyeb9"\nmsgstr "Explicit"'
        ),
        catalog(one.replace('msgid "First"', 'msgid invalid'), two),
        catalog(one, two.replace('#: src/app/second.ts', '#: malformed')),
        catalog(one.replace('msgid "First"', 'msgid "\\u0046irst"'), two),
        originalCatalog.replaceAll('\n', '\r\n'),
      ]) {
        write(file, invalid);
        const first = commit();
        write(file, invalid.replaceAll('src/app/old.tsx', 'src/app/new.tsx'));
        const metadata = commit();
        check(first, metadata, [true, true, true]);
        assert.equal(
          changed('container-validation', first, metadata, cwd),
          true
        );
        assert.equal(
          changed('release-infrastructure', first, metadata, cwd),
          false
        );
      }
    }
    if (exempt) {
      // Lingui trims Unicode whitespace before interpreting explicit-ID
      // markers. Reordering these two entries changes which translation wins
      // the compiled key syyeb9, even though the PO entries are unchanged.
      for (const padding of [
        '\t',
        '\u00a0',
        '\u2003',
        '\u202f',
        '\u0085',
        '\u200b',
      ]) {
        const explicit =
          '#. ' +
          padding +
          'js-lingui-explicit-id\nmsgid "syyeb9"\nmsgstr "Explicit"';
        write(file, catalog(one, explicit, two));
        const ordered = commit();
        write(file, catalog(explicit, one, two));
        const moved = commit();
        check(ordered, moved, [true, true, true]);
        assert.equal(
          changed('container-validation', ordered, moved, cwd),
          true
        );
        assert.equal(
          changed('release-infrastructure', ordered, moved, cwd),
          false
        );
      }
    }
    // Same text with a different mode is never metadata maintenance.
    write(file, originalCatalog);
    const regular = commit();
    git('update-index', '--chmod=+x', '--', file);
    git('commit', '-qm', 'mode only');
    const executable = git('rev-parse', 'HEAD');
    check(regular, executable, [true, true, true]);
    git('update-index', '--chmod=-x', '--', file);
    git('commit', '-qm', 'restore mode');
    rmSync(path.join(cwd, file));
    const deleted = commit();
    check(regular, deleted, [true, true, true]);
    before = deleted;
  }

  for (const file of [
    'packages/web/src/lib/player.test.ts',
    'packages/web/scripts/playback-recovery.mjs',
    'packages/web/scripts/notices-browser.mjs',
    'packages/web/README.md',
    'packages/ui/src/button.spec.tsx',
    'packages/web/eslint.config.mjs',
  ]) {
    write(file);
    after = commit();
    check(before, after, [false, false, false]);
    assert.equal(changed('server-validation', before, after, cwd), true);
    before = after;
  }
  for (const file of [
    'packages/web/Dockerfile',
    'packages/web/nginx.conf',
    'packages/web/manifest.json',
    'packages/frontend/public/web-app-manifest-192x192.png',
    'packages/frontend/src/app.tsx',
    'packages/core/src/playback/backend.ts',
    'scripts/engine-pins.env',
    'Dockerfile',
    'scripts/docker/use-debian-snapshot.sh',
    'scripts/docker/publish-index.sh',
    'scripts/docker/verify-platforms.jq',
    '.github/workflows/deploy-docker.yml',
  ]) {
    write(file);
    after = commit();
    check(before, after, [true, false, false]);
    before = after;
  }
  for (const file of [
    'packages/docs/src/content/page.mdx',
    'docs/install.md',
    'README.md',
    '.github/workflows/docs.yml',
    '.github/workflows/venaryo-demo-pages.yml',
    'demo/index.html',
    'scripts/gen-env-docs.ts',
    'scripts/env-docs-i18n.ts',
    'scripts/env-docs-i18n.test.ts',
    'scripts/env-docs.pt-br.json',
    'scripts/env-docs-pt-br/runtime-75-243.json',
    '.github/ISSUE_TEMPLATE/1-app.yml',
    '.github/FUNDING.yml',
    '.vscode/settings.json',
    'branding/venaryo-preview.webp',
    'branding/SVG/Logo Gradient.svg',
    'packages/smart-tv/boot.js',
    'packages/smart-tv/scripts/build.mjs',
    'packages/smart-tv/package.json',
    'packages/frontend/README.md',
    'packages/smart-tv/README.md',
    'packages/smart-tv/CHANGELOG.md',
    'packages/smart-tv/feed-release.md',
  ]) {
    write(file, 'documentation-only update');
    after = commit();
    check(before, after, [false, false, false]);
    assert.equal(changed('server-validation', before, after, cwd), false);
    assert.equal(changed('container-validation', before, after, cwd), false);
    before = after;
  }
  write('packages/docs/src/content/page.mdx', 'mixed documentation update');
  write('packages/web/src/app/settings/about.tsx');
  after = commit();
  check(before, after, [true, true, true]);
  before = after;
  write('packages/core/src/config/runtime.ts');
  after = commit();
  check(before, after, [true, false, false]);
  before = after;
  for (const file of [
    'packages/core/src/utils/example.spec.ts',
    'packages/server/src/air-date.test.ts',
    'packages/core/test/setup.ts',
    'packages/server/test/fixtures/cache-warm-plan.ts',
    'packages/frontend/src/components/example.test.tsx',
    'packages/frontend/vitest.config.ts',
  ]) {
    write(file, 'backend validation');
    after = commit();
    check(before, after, [false, false, false]);
    assert.equal(changed('server-validation', before, after, cwd), true);
    before = after;
  }
  for (const file of [
    'packages/android/app/src/test/kotlin/FooTest.kt',
    'packages/android/build-logic/src/test/kotlin/TaskTest.kt',
    'packages/android/bridge/src/androidTest/kotlin/BridgeTest.kt',
    'packages/android/natives/rust/tests/recovery.rs',
    'packages/desktop/app/tests/recovery.rs',
    'packages/desktop/core/tests/fixtures/state.json',
  ]) {
    write(file);
    after = commit();
    check(before, after, [false, false, false]);
    before = after;
  }
  write('packages/core/src/builtins/base/nab/test.ts');
  after = commit();
  check(before, after, [true, false, false]);
  before = after;
  write('packages/desktop/THIRD-PARTY.md');
  after = commit();
  check(before, after, [false, true, false]);
  before = after;
  for (const file of [
    '.github/workflows/release.yml',
    '.github/release/conventional.mjs',
    '.github/release/publish.mjs',
    '.github/release/config.mjs',
    '.github/release/final-gate.mjs',
    '.github/workflows/venaryo-container-check.yml',
    '.github/workflows/web-translations.yml',
    '.github/workflows/smart-tv-check.yml',
    '.github/workflows/venaryo-engine-check.yml',
    '.github/workflows/android-check.yml',
    '.github/workflows/desktop-check.yml',
    '.github/scripts/test-venaryo-packaged-media.sh',
    '.github/scripts/test-venaryo-ivybridge.sh',
    'scripts/docker/test-image-index.py',
    '.github/actions/venaryo-node/action.yml',
    '.github/scripts/venaryo-check-format.sh',
    '.prettierrc',
    'packages/frontend/eslint.config.mjs',
    '.github/workflows/update-header-presets.yml',
    '.github/workflows/venaryo-engine-update.yml',
    '.github/workflows/smart-tv-build.yml',
    '.github/scripts/engine-update-branch.sh',
    '.github/scripts/engine_pins.py',
    'scripts/update-header-presets.mjs',
  ]) {
    write(file, 'infrastructure-only check update');
    after = commit();
    check(before, after, [false, false, false]);
    assert.equal(changed('release-infrastructure', before, after, cwd), true);
    if (
      file === '.github/workflows/venaryo-container-check.yml' ||
      file === '.github/scripts/test-venaryo-packaged-media.sh' ||
      file === '.github/scripts/test-venaryo-ivybridge.sh' ||
      file === 'scripts/docker/test-image-index.py'
    )
      assert.equal(changed('container-validation', before, after, cwd), true);
    if (
      file === '.github/scripts/test-venaryo-packaged-media.sh' ||
      file === '.github/actions/venaryo-node/action.yml' ||
      file === '.github/scripts/venaryo-check-format.sh' ||
      file === '.prettierrc' ||
      file === 'packages/frontend/eslint.config.mjs'
    )
      assert.equal(changed('server-validation', before, after, cwd), true);
    before = after;
  }
  for (const [file, script, buildScopes] of [
    ['package.json', 'test:release', [true, false, false]],
    ['packages/web/package.json', 'test:venaryo', [true, true, true]],
    ['packages/core/package.json', 'test', [true, true, true]],
    [
      'packages/server/package.json',
      'test:episode-monitor',
      [true, false, false],
    ],
  ]) {
    write(
      file,
      JSON.stringify({ scripts: { [script]: 'old test', build: 'build' } })
    );
    before = commit();
    write(
      file,
      JSON.stringify({ scripts: { [script]: 'new test', build: 'build' } })
    );
    after = commit();
    check(before, after, [false, false, false]);
    assert.equal(changed('server-validation', before, after, cwd), true);
    before = after;
    write(
      file,
      JSON.stringify({ scripts: { [script]: 'new test', build: 'new build' } })
    );
    after = commit();
    check(before, after, buildScopes);
    before = after;
    write(
      file,
      JSON.stringify({
        scripts: {
          [script]: 'new test',
          build: 'new build',
          newUnknownScript: 'unknown',
        },
      })
    );
    after = commit();
    check(before, after, buildScopes);
    before = after;
  }
  // Exempt the exact browser fixture, not shared runtime or unknown scripts.
  write('packages/web/scripts/notices-browser.mjs', 'updated test cases');
  write('packages/web/src/features/notices/model.ts', 'runtime change');
  after = commit();
  check(before, after, [true, true, true]);
  before = after;
  write('packages/web/scripts/future-build-step.mjs');
  after = commit();
  check(before, after, [true, true, true]);
  before = after;
  write('packages/desktop/core/tests/fixtures/state.json', 'new fixture');
  write('packages/desktop/app/src/real.rs');
  after = commit();
  check(before, after, [false, true, false]);
  before = after;
  write('packages/android/app/src/test/kotlin/FooTest.kt', 'new tests');
  write('packages/android/app/src/main/kotlin/Real.kt');
  after = commit();
  check(before, after, [false, false, true]);
  before = after;
  write('packages/core/src/utils/example.spec.ts', 'new tests');
  write('packages/core/src/playback/runtime.ts');
  after = commit();
  check(before, after, [true, false, false]);
  before = after;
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
