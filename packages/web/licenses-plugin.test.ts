import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { buildLicenseManifest } from './licenses-plugin';

const baseMetadata = {
  name: '@example/ui',
  version: '1.0.0',
  license: 'MIT',
  repository: 'git+https://example.invalid/ui.git',
};

test('license asset is byte-identical for shuffled modules and served roots', (t) => {
  const fixture = mkdtempSync(join(tmpdir(), 'venaryo-licences-'));
  t.after(() => rmSync(fixture, { recursive: true, force: true }));
  function add(
    directory: string,
    metadata: Record<string, unknown>,
    files: Record<string, string>
  ) {
    const root = join(fixture, directory, 'node_modules', '@example', 'ui');
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, 'package.json'), JSON.stringify(metadata));
    for (const [file, text] of Object.entries(files)) {
      const target = join(root, file);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, text);
    }
    return root;
  }
  const one = add('z-first', baseMetadata, {
    LICENCE: 'Shared licence\nLine two\n',
    'LICENSE.txt': 'Shared licence\nLine two\n',
    'NOTICE.md': 'Notice from bundled copy',
    'ignored/NOTICE.txt': 'Not served',
  });
  const two = add('a-second', baseMetadata, {
    COPYING: 'Shared licence\nLine two\n',
    'other/project-COPYING.LGPLv2.1': 'LGPL text\n\nSecond paragraph',
    'other/project-SOURCE.txt': 'Source code notice',
    'node_modules/other/LICENSE': 'Nested npm package, not served',
  });
  const three = add(
    'another',
    { ...baseMetadata, version: '2.0.0' },
    {
      'LICENSE.txt': 'Different version',
    }
  );
  const four = add(
    'variant',
    {
      ...baseMetadata,
      license: { type: 'Apache-2.0' },
      homepage: 'https://example.invalid/variant',
    },
    { COPYING: 'Shared licence\nLine two\n' }
  );
  const five = add(
    'other',
    {
      name: 'another-library',
      licenses: [{ type: 'BSD-3-Clause' }, { type: 'MIT' }],
    },
    {
      LICENSE: 'Shared licence\nLine two\n',
      'NOTICE.txt': 'Separate copyright',
    }
  );
  const servedOnly = add(
    'served-only',
    { name: 'packaged-file' },
    {
      'deep/project-NOTICE': 'Packaged third-party notice',
    }
  );
  const noPackage = join(fixture, 'missing-package');
  const order = [five, four, one, three, two, one, noPackage];
  const baseline = buildLicenseManifest(order, [two, servedOnly]);
  const bytes = JSON.stringify(baseline);
  function hash(content: string) {
    return createHash('sha256').update(content).digest('hex').slice(0, 8);
  }
  for (let shift = 0; shift < order.length; shift++) {
    const modules = [...order.slice(shift), ...order.slice(0, shift)];
    for (const roots of [modules, [...modules].reverse()]) {
      const result = JSON.stringify(
        buildLicenseManifest(roots, [servedOnly, two])
      );
      assert.equal(result, bytes);
      assert.equal(hash(result), hash(bytes));
    }
  }
  // Verify content, identity and references independently of their numeric IDs.
  assert.deepEqual(baseline.texts, [
    'Different version',
    'LGPL text\n\nSecond paragraph',
    'Notice from bundled copy',
    'Packaged third-party notice',
    'Separate copyright',
    'Shared licence\nLine two',
    'Source code notice',
  ]);
  assert.deepEqual(
    baseline.libraries.map((entry) => ({
      name: entry.name,
      version: entry.version,
      licence: entry.licence,
      url: entry.url,
      texts: entry.texts.map((id) => baseline.texts[id]),
    })),
    [
      {
        name: '@example/ui',
        version: '1.0.0',
        licence: 'Apache-2.0',
        url: 'https://example.invalid/variant',
        texts: ['Shared licence\nLine two'],
      },
      {
        name: '@example/ui',
        version: '1.0.0',
        licence: 'MIT',
        url: 'https://example.invalid/ui',
        texts: [
          'LGPL text\n\nSecond paragraph',
          'Notice from bundled copy',
          'Shared licence\nLine two',
          'Source code notice',
        ],
      },
      {
        name: '@example/ui',
        version: '2.0.0',
        licence: 'MIT',
        url: 'https://example.invalid/ui',
        texts: ['Different version'],
      },
      {
        name: 'another-library',
        version: undefined,
        licence: 'BSD-3-Clause OR MIT',
        url: undefined,
        texts: ['Separate copyright', 'Shared licence\nLine two'],
      },
      {
        name: 'packaged-file',
        version: undefined,
        licence: undefined,
        url: undefined,
        texts: ['Packaged third-party notice'],
      },
    ]
  );
});

test('libraries without notice files are still advertised', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'venaryo-no-licence-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(
    join(root, 'package.json'),
    JSON.stringify({ name: 'example', license: 'MIT' })
  );
  assert.deepEqual(buildLicenseManifest([root]), {
    texts: [],
    libraries: [
      {
        name: 'example',
        version: undefined,
        licence: 'MIT',
        url: undefined,
        texts: [],
      },
    ],
  });
});
