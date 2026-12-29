import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

// js-yaml is pinned in the existing release toolchain's lockfile.
const require = createRequire(import.meta.url);
const { load } = require('js-yaml');
const callerPath = (name) => './.github/workflows/' + name + '.yml';
const workflow = (name) =>
  load(
    readFileSync(
      new URL('../workflows/' + name + '.yml', import.meta.url),
      'utf8'
    )
  );

for (const product of ['desktop', 'android']) {
  const caller = workflow(product + '-release');
  const job = caller.jobs.release;
  assert.deepEqual(Object.keys(caller.jobs), ['scope', 'release']);
  assert.deepEqual(caller.on.push.branches, ['Venaryo']);
  assert.ok('workflow_dispatch' in caller.on);
  assert.equal(caller.jobs.scope.with.product, product);
  assert.equal(job.needs, 'scope');
  assert.equal(job.uses, callerPath('venaryo-app-release'));
  assert.deepEqual(job.concurrency, {
    group: product + '-release',
    queue: 'max',
  });
  assert.equal(job.permissions.contents, 'write');
  assert.equal(job.with.product, product);
  assert.equal(job.secrets, product === 'android' ? 'inherit' : undefined);
  assert.match(job.if, /needs\.scope\.outputs\.eligible == 'true'/);
  assert.match(job.if, /github\.repository_id == '1486835197'/);
  assert.match(job.if, /github\.ref == 'refs\/heads\/Venaryo'/);
}

const orchestrator = workflow('venaryo-app-release');
assert.deepEqual(Object.keys(orchestrator.on), ['workflow_call']);
assert.equal(orchestrator.concurrency, undefined);
assert.equal(orchestrator.permissions.contents, 'read');
const version = orchestrator.jobs.version;
assert.equal(version.needs, undefined);
assert.equal(version.concurrency, undefined);
assert.ok(
  version.steps.some(
    (step) =>
      step.with?.['fetch-depth'] === 0 && step.with?.ref === '${{ github.sha }}'
  )
);
assert.ok(version.steps.some((step) => step.run?.includes('app-version.sh')));
for (const product of ['desktop', 'android']) {
  const build = orchestrator.jobs[product];
  assert.equal(build.needs, 'version');
  assert.equal(build.if, "inputs.product == '" + product + "'");
  assert.equal(build.uses, callerPath(product + '-build'));
  assert.equal(build.concurrency, undefined);
  assert.equal(build.permissions.contents, 'write');
  assert.equal(build.secrets, product === 'android' ? 'inherit' : undefined);
  assert.equal(build.with.channel, 'stable');
  assert.equal(build.with.version, '${{ needs.version.outputs.version }}');
  assert.equal(build.with.release, '${{ needs.version.outputs.release }}');
  const native = workflow(product + '-build');
  assert.deepEqual(Object.keys(native.on), ['workflow_call']);
  assert.notEqual(native.concurrency?.group, product + '-release');
  for (const job of Object.values(native.jobs)) {
    assert.notEqual(job.concurrency?.group, product + '-release');
  }
  assert.ok(
    Object.values(native.jobs).some((job) =>
      job.steps?.some((step) => step.run?.includes('app-version.sh'))
    ),
    'native publisher must independently revalidate the selected tag'
  );
}

assert.ok(
  version.steps.some((step) =>
    step.run?.includes('test-core-browser-boundary.mjs')
  )
);
const desktopCheck = workflow('desktop-check');
for (const [name, group] of [
  ['desktop-check', 'desktop-check'],
  ['venaryo-desktop-auth-check', 'desktop-auth-check'],
]) {
  assert.deepEqual(workflow(name).concurrency, {
    group:
      group +
      "-${{ github.ref }}-${{ github.run_attempt == 1 && 'initial' || github.run_id }}",
    'cancel-in-progress': true,
  });
}

assert.ok(desktopCheck.on.push.paths.includes('packages/desktop/app/**'));
assert.ok(desktopCheck.on.push.paths.includes('packages/desktop/core/**'));
assert.ok(
  desktopCheck.on.push.paths.includes('packages/desktop/THIRD-PARTY.md')
);
assert.ok(
  desktopCheck.jobs.check.steps.some(
    (step) => step.run === 'cargo test --locked'
  )
);
const androidCheck = workflow('android-check');
assert.ok(androidCheck.on.push.paths.includes('packages/android/**'));
assert.ok(
  androidCheck.jobs.build.steps.some((step) =>
    step.run?.includes('testDebugUnitTest')
  )
);
assert.ok(
  androidCheck.jobs.build.steps.some((step) =>
    step.run?.includes('assembleDebugAndroidTest')
  )
);
assert.ok(
  androidCheck.jobs.build.steps.some(
    (step) =>
      step.if ===
        "hashFiles('packages/android/build-logic/src/test/**') != ''" &&
      step.run === './gradlew -p build-logic test'
  )
);
assert.equal(
  workflow('venaryo-container-check').jobs.scope.with.product,
  'container-validation'
);
const validation = workflow('venaryo-release-infrastructure');
assert.deepEqual(validation.on.push.branches, ['Venaryo']);
assert.deepEqual(validation.on.pull_request.branches, ['Venaryo']);
assert.equal(validation.on.push.paths, undefined);
assert.equal(validation.permissions.contents, 'read');
assert.ok(
  validation.jobs.checks.steps.some((step) =>
    step.run?.includes('test-app-workflows.mjs')
  )
);
const recovery = workflow('venaryo-macos-capacity');
assert.deepEqual(recovery.permissions, {});
assert.deepEqual(recovery.on.workflow_run, {
  workflows: ['Desktop Check', 'Venaryo Desktop auth smoke', 'Desktop Release'],
  types: ['completed'],
  branches: ['Venaryo'],
});
assert.deepEqual(Object.keys(recovery.on).sort(), [
  'workflow_dispatch',
  'workflow_run',
]);
const controller = recovery.jobs.recover;
assert.deepEqual(controller.permissions, {
  actions: 'write',
  checks: 'read',
  contents: 'read',
});
assert.equal(controller['runs-on'], 'ubuntu-24.04');
assert.equal(controller.concurrency.queue, 'max');
assert.match(controller.concurrency.group, /workflow_run.id/);
assert.match(controller.if, /workflow_run.event == 'push'/);
assert.match(controller.if, /github.repository_id == '1486835197'/);
assert.match(controller.if, /github.actor == 'github-actions\[bot\]'/);
assert.equal(controller.steps[0].with.ref, '${{ github.workflow_sha }}');
assert.equal(controller.steps[0].with['persist-credentials'], false);
assert.ok(
  validation.jobs.checks.steps.some((s) =>
    s.run?.includes('test-venaryo-macos-capacity.py')
  )
);
const serverCI = workflow('venaryo-ci');
assert.equal(serverCI.jobs.scope.with.product, 'server-validation');
assert.equal(serverCI.jobs['release-scope'].with.product, 'server');
assert.deepEqual(serverCI.jobs.quality.needs, ['scope', 'release-scope']);
assert.equal(
  serverCI.jobs.quality.steps.find(
    (step) => step.name === 'Server-owned changes in this push'
  ).if,
  "github.event_name == 'push' && needs.release-scope.outputs.eligible == 'true'"
);
assert.ok(
  serverCI.jobs.quality.steps.some((step) =>
    step.run?.includes('pnpm -F frontend lint')
  )
);
const serverSteps = serverCI.jobs.validate.steps;
const monitorCheck = serverSteps.findIndex(
  (step) => step.name === 'Exercise the episode monitor with isolated SQLite'
);
const buildCheck = serverSteps.findIndex(
  (step) => step.run === 'pnpm run build'
);
assert.ok(buildCheck >= 0 && monitorCheck > buildCheck);
assert.equal(
  serverSteps[monitorCheck].run,
  'pnpm -F server test:episode-monitor'
);
const tvCheck = workflow('smart-tv-check');
assert.deepEqual(tvCheck.on.push.branches, ['Venaryo']);
assert.equal(tvCheck.on.push.paths, undefined);
assert.equal(tvCheck.jobs.build.needs, 'scope');
assert.ok(
  tvCheck.jobs.scope.steps.some((step) =>
    step.run?.includes('node .github/release/scope.mjs "$platform"')
  )
);
assert.equal(tvCheck.jobs.build.uses, callerPath('smart-tv-build'));
const engineCheck = workflow('venaryo-engine-check');
assert.ok(engineCheck.on.push.paths.includes('.github/scripts/*engine*'));
assert.ok(
  engineCheck.on.push.paths.includes('.github/workflows/venaryo-engine-*.yml')
);
const classifier = workflow('venaryo-product-scope');
assert.equal(classifier.permissions.contents, 'read');
assert.ok(
  classifier.jobs.classify.steps.some(
    (step) =>
      step.name === 'Install pinned release scope parser' &&
      step.if === "steps.dependency-scope.outputs.needed == 'true'"
  )
);
const steps = classifier.jobs.classify.steps;
const pending = steps.find((step) => step.id === 'pending');
for (const condition of [
  "github.event_name == 'push'",
  "github.repository == 'isyuricunha/Venaryo'",
  "github.repository_id == '1486835197'",
  "github.ref == 'refs/heads/Venaryo'",
  "inputs.product == 'server' || inputs.product == 'container-validation'",
  "steps.classify.outputs.eligible == 'false'",
])
  assert.ok(pending.if.includes(condition));
assert.equal(pending.env.GH_TOKEN, undefined);
assert.ok(pending.run.includes('server-catchup.mjs plan "$BEFORE" "$AFTER"'));
assert.ok(
  steps
    .filter((step) => step.run?.includes('npm ci'))
    .every((step) => !step.env?.GH_TOKEN)
);
const carry = steps.find((step) => step.id === 'catchup');
assert.equal(carry.if, "steps.pending.outputs.base != ''");
assert.equal(carry.env.GH_TOKEN, '${{ github.token }}');
assert.ok(carry.run.includes('server-catchup.mjs verify "$BEFORE" "$AFTER"'));
const netParser = steps.find(
  (step) => step.name === 'Install pinned scope parser for the unreleased range'
);
assert.equal(
  netParser.if,
  "steps.pending.outputs.needs_parser == 'true' && steps.dependency-scope.outputs.needed != 'true'"
);
assert.ok(
  steps.indexOf(pending) < steps.indexOf(netParser) &&
    steps.indexOf(netParser) < steps.indexOf(carry)
);
assert.equal(
  classifier.jobs.classify.outputs.eligible,
  "${{ steps.classify.outputs.eligible == 'true' || steps.catchup.outputs.eligible == 'true' }}"
);
assert.ok(
  validation.jobs.checks.steps.some((step) =>
    step.run?.includes('test-server-catchup.mjs')
  )
);
const serverRelease = workflow('release');
assert.ok(
  !serverRelease.on.workflow_run.workflows.includes(validation.name),
  'the independent release validation must never authorize a server release'
);
console.log(
  'PASS serialized release slot, exact SHA, native rechecks, read-only validation, and isolated release triggers'
);
