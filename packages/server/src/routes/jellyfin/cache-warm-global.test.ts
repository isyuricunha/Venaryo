import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';

const exec = promisify(execFile);

it('warms matching configurations without an alias and preserves viewer isolation', async () => {
  const { stdout } = await exec(
    process.execPath,
    [
      '--import',
      'tsx',
      fileURLToPath(
        new URL('../../../test/fixtures/cache-warm-global.mjs', import.meta.url)
      ),
    ],
    { timeout: 35000 }
  );
  expect(stdout).toContain('global cache warm integration passed');
}, 40000);
