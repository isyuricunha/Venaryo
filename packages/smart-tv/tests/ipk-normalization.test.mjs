import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

test('LG IPK normalization is deterministic and preserves the SDK payload', () => {
  const windows = process.platform === 'win32';
  const script = fileURLToPath(
    new URL('test_normalize_ipk.py', import.meta.url)
  );
  const result = spawnSync(
    windows ? 'py' : 'python3',
    [...(windows ? ['-3'] : []), '-B', script],
    { encoding: 'utf8' }
  );
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stdout + result.stderr);
});
