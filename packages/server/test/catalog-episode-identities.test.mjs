import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { it } from 'vitest';

// Run the real ESM core just like the server, not through a nested Vite graph.
// That also keeps the temporary SQLite store isolated from other test workers.
it('qualifies catalog variants through the Jellyfin HTTP API', async () => {
  await promisify(execFile)(
    process.execPath,
    [
      '--import',
      'tsx',
      '--test',
      '--test-force-exit',
      'test/catalog-episode-identities.mjs',
    ],
    { cwd: fileURLToPath(new URL('../', import.meta.url)), timeout: 50_000 }
  );
}, 60_000);
