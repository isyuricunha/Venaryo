import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';

const exec = promisify(execFile);

it('warms public metadata across passes with a one-request cap', async () => {
  const { stdout } = await exec(
    process.execPath,
    [
      '--import',
      'tsx',
      fileURLToPath(
        new URL(
          '../../../test/fixtures/cache-warm-budget-one.mjs',
          import.meta.url
        )
      ),
    ],
    { timeout: 25000 }
  );
  expect(stdout).toContain('one-request public warming integration passed');
}, 30000);
