// Use the shared release version when supplied, or the local package default.
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { zipSync } from 'fflate';
import { resolveTvVersion } from './version.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const platform = process.argv[2];
const { version: defaultVersion } = JSON.parse(
  readFileSync(join(root, 'package.json'), 'utf8')
);
const version = resolveTvVersion(
  defaultVersion,
  process.env.VENARYO_TV_VERSION
);
const out = join(root, 'out');

function run(command, args, options = {}) {
  const { status, error } = spawnSync(command, args, {
    cwd: root,
    stdio: 'inherit',
    ...options,
  });
  if (error) throw error;
  if (status !== 0) throw new Error(command + ' did not complete successfully');
}

if (
  !['webos', 'tizen'].includes(platform) ||
  process.argv.slice(3).some((arg) => arg !== '--build-web')
)
  throw new Error('Usage: node scripts/build.mjs <webos|tizen> [--build-web]');
if (process.argv.includes('--build-web')) {
  const options = {
    env: { ...process.env, APP_VERSION: version, VENARYO_TV_BUILD: '1' },
  };
  if (process.platform === 'win32') {
    // This command is static; no user input is interpolated into a shell.
    run(
      'cmd.exe',
      ['/d', '/c', 'pnpm -F @aiostreams/web build:standalone'],
      options
    );
  } else {
    run('pnpm', ['-F', '@aiostreams/web', 'build:standalone'], options);
  }
}

function readableTree(directory) {
  // The TV may run the app and Luna service under different identities.
  chmodSync(directory, 0o755);
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const file = join(directory, entry.name);
    if (entry.isDirectory()) readableTree(file);
    else if (entry.isFile()) chmodSync(file, 0o644);
    else throw new Error('Unexpected non-regular TV payload entry');
  }
}

function stageApp(manifest, withVersion, scripts = []) {
  const stage = join(out, platform);
  if (!existsSync(join(root, '../web/dist-standalone/index.html'))) {
    throw new Error(
      'Missing standalone client; use build:webos or build:tizen to compile it first.'
    );
  }
  rmSync(stage, { recursive: true, force: true });
  cpSync(join(root, '../web/dist-standalone'), stage, {
    recursive: true,
    filter(source) {
      if (lstatSync(source).isSymbolicLink())
        throw new Error('TV payload must not contain symlinks');
      return !source.endsWith('.map');
    },
  });
  cpSync(join(root, platform), stage, { recursive: true });
  cpSync(join(root, 'boot.js'), join(stage, 'boot.js'));
  const file = join(stage, manifest);
  writeFileSync(file, withVersion(readFileSync(file, 'utf8')));
  const index = join(stage, 'index.html');
  const tags = ['boot.js', ...scripts].map(
    (src) => `<script src="${src}"></script>`
  );
  const html = readFileSync(index, 'utf8');
  if (!/<head(?:\s[^>]*)?>/i.test(html) || html.includes('src="boot.js"')) {
    throw new Error(
      'Unexpected entry point: could not insert the native TV bootstrap'
    );
  }
  writeFileSync(
    index,
    html.replace(/<head(?:\s[^>]*)?>/i, (head) => head + tags.join(''))
  );
  readableTree(stage);
  return stage;
}

function sign(stage, profile) {
  if (process.platform === 'win32') {
    throw new Error(
      'On Windows, build unsigned and sign out/tizen with Tizen Studio.'
    );
  }
  const result = mkdtempSync(join(out, 'signed-'));
  try {
    run('tizen', [
      'package',
      '-t',
      'wgt',
      '-s',
      profile,
      '-o',
      result,
      '--',
      stage,
    ]);
    const widgets = readdirSync(result).filter((name) => name.endsWith('.wgt'));
    if (widgets.length !== 1)
      throw new Error('Expected exactly one signed Tizen widget');
    cpSync(join(result, widgets[0]), join(out, 'Venaryo.wgt'));
  } finally {
    rmSync(result, { recursive: true, force: true });
  }
}

// Installers sign it for each TV with that TV's own certificate.
function writeUnsigned(stage, file) {
  const files = {};
  for (const name of readdirSync(stage, { recursive: true }).sort()) {
    const path = join(stage, name);
    if (lstatSync(path).isFile())
      files[name.split(sep).join('/')] = readFileSync(path);
  }
  writeFileSync(
    file,
    zipSync(files, { level: 6, mtime: new Date(2000, 0, 1) })
  );
}

if (platform === 'webos') {
  const stage = stageApp('appinfo.json', (text) => {
    const { id, ...rest } = JSON.parse(text);
    return JSON.stringify({ id, version, ...rest }, null, 2);
  });
  const cli = dirname(
    createRequire(import.meta.url).resolve('@webos-tools/cli/package.json')
  );
  const svc = join(out, 'lg-service');
  rmSync(svc, { recursive: true, force: true });
  cpSync(join(root, 'webos-service'), svc, { recursive: true });
  const servicePackage = join(svc, 'package.json');
  const service = JSON.parse(readFileSync(servicePackage, 'utf8'));
  writeFileSync(
    servicePackage,
    JSON.stringify({ ...service, version }, null, 2)
  );
  readableTree(svc);
  run(process.execPath, [
    join(cli, 'bin/ares-package.js'),
    stage,
    svc,
    '--outdir',
    out,
    '--no-minify',
  ]);
  const { id } = JSON.parse(readFileSync(join(stage, 'appinfo.json'), 'utf8'));
  const ipk = join(out, `${id}_${version}_all.ipk`);
  // Normalize only the unsigned SDK output so repeating a release build
  // with the same inputs does not conflict with immutable release assets.
  const python = process.platform === 'win32' ? 'py' : 'python3';
  run(python, [
    ...(process.platform === 'win32' ? ['-3'] : []),
    join(root, 'scripts/normalize_ipk.py'),
    ipk,
  ]);
} else if (platform === 'tizen') {
  const stage = stageApp(
    'config.xml',
    (text) => text.replace('<widget ', `<widget version="${version}" `),
    ['$WEBAPIS/webapis/webapis.js']
  );
  const profile = process.env.TIZEN_PROFILE;
  if (profile) sign(stage, profile);
  else writeUnsigned(stage, join(out, 'Venaryo.wgt'));
} else {
  console.error('Usage: node scripts/build.mjs <webos|tizen>');
  process.exit(1);
}
