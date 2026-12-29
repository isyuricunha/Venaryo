// Build-only dependencies are not included in the TV package.
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const root = path.resolve(__dirname, '../..');
function run(bin, args, signal) {
  const command = path.join(__dirname, 'node_modules', '.bin', bin);
  const result = spawnSync(command, args, {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, TZ: 'America/Sao_Paulo' },
  });
  process.stdout.write(result.stdout || '');
  process.stderr.write(result.stderr || '');
  if (
    result.error ||
    result.status !== 0 ||
    (signal && !result.stdout.includes(signal))
  )
    process.exit(1);
}
run('bsc', ['--project', 'bsconfig.json']);
run(
  'brs',
  ['--root', 'tests', 'components/Domain.brs', 'tests/DomainSpec.brs'],
  'VENARYO_ROKU_FIXTURES_OK'
);
run(
  'brs',
  [
    '--root',
    'tests',
    'components/Domain.brs',
    'components/VenaryoScene.brs',
    'components/Playback.brs',
    'tests/TaskRecorder.brs',
    'tests/FlowSpec.brs',
  ],
  'VENARYO_ROKU_FLOWS_OK'
);
