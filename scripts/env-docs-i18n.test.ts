import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  bootstrapCoverage,
  extractBootstrapTables,
  mergeRuntimeTranslations,
  runtimeCoverage,
} from './env-docs-i18n.js';

test('runtime coverage tracks missing and source drift, not merely key presence', () => {
  const catalog = [
    { key: 'a', env: 'A', source: 'old' },
    { key: 'b', env: null, source: 'new' },
    { key: 'c', env: 'C', source: 'same' },
  ];
  const map = mergeRuntimeTranslations({
    a: { source: 'old', translation: 'antigo' },
    b: { source: 'previous', translation: 'anterior' },
    z: { source: 'unused', translation: 'não usado' },
  });
  assert.deepEqual(runtimeCoverage(catalog, map), {
    total: 3,
    translated: 1,
    missing: 2,
    stale: ['b'],
    unknown: ['z'],
  });
});
test('reject duplicate ownership and empty translation values', () => {
  const row = { a: { source: 'old', translation: 'antigo' } };
  assert.throws(() => mergeRuntimeTranslations(row, row), /Duplicate/);
  assert.throws(
    () => mergeRuntimeTranslations({ a: { source: 'old', translation: ' ' } }),
    /Invalid/
  );
  assert.throws(() => mergeRuntimeTranslations([]), /Invalid/);
});
test('bootstrap preserves variable identity, default, and escaped pipes', () => {
  const tables = extractBootstrapTables(
    '### Essential\n\n| Variable | Default | Description |\n| --- | --- | --- |\n| `A` | `123` | use x\\|y |\n| `B` | — | text |\n'
  );
  assert.deepEqual(tables.get('Essential')?.[2], ['`A`', '`123`', 'use x\\|y']);
  assert.deepEqual(bootstrapCoverage(tables, { A: 'texto', Z: 'não usado' }), {
    total: 2,
    translated: 1,
    missing: ['B'],
    unknown: ['Z'],
  });
});
