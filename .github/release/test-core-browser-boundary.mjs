import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { webCoreRuntimeFiles } from './scope.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const noExtension = (value) => value.replace(/\.[cm]?[jt]sx?$/, '');
const allowed = new Set(webCoreRuntimeFiles.map(noExtension));

function corePath(file, specifier) {
  if (specifier === '@aiostreams/core') return 'packages/core';
  if (specifier.startsWith('@aiostreams/core/'))
    return 'packages/core/' + specifier.slice('@aiostreams/core/'.length);
  if (specifier.startsWith('.')) {
    const relative = path.posix.normalize(
      path.posix.join(path.posix.dirname(file), specifier)
    );
    if (relative === 'packages/core' || relative.startsWith('packages/core/'))
      return relative;
  }
  return null;
}

function checkSpecifier(file, specifier, moduleReference = false) {
  const target = corePath(file, specifier);
  // The shared core modules are intentionally dependency-free apart from
  // other members of this closure. Their npm dependency subtree is omitted
  // from native lock comparisons; a new runtime edge must fail closed.
  const inSharedCore = allowed.has(noExtension(file));
  if (
    (target && !allowed.has(noExtension(target))) ||
    (inSharedCore && moduleReference && !target)
  )
    throw new Error(
      'Unreviewed core browser runtime import: ' +
        specifier +
        ' in ' +
        file +
        '. Update the shared runtime scope and dependency closure before release.'
    );
}

function pureTypeNamed(clause) {
  return (
    clause &&
    ts.isNamedImports(clause) &&
    clause.elements.length > 0 &&
    clause.elements.every((element) => element.isTypeOnly)
  );
}

export function checkConsumer(file, content) {
  const parsed = ts.createSourceFile(
    file,
    content,
    ts.ScriptTarget.Latest,
    true
  );
  if (parsed.parseDiagnostics.length)
    throw new Error('Cannot parse browser consumer: ' + file);
  function literalOrFail(expression) {
    if (!expression) return;
    if (ts.isStringLiteralLike(expression)) {
      checkSpecifier(file, expression.text, true);
    } else if (
      allowed.has(noExtension(file)) ||
      /@aiostreams\/core|(?:\.\.\/)+core\//.test(expression.getText(parsed))
    ) {
      throw new Error(
        'Unreviewed dynamic core browser runtime import in ' + file
      );
    }
  }
  function visit(node) {
    if (ts.isTypeNode(node)) return;
    // Also catch a core path stored in a variable before a dynamic import
    // or require. Type-only declarations and import type nodes are skipped.
    if (ts.isStringLiteralLike(node)) {
      checkSpecifier(file, node.text);
      return;
    }
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;
      if (
        !clause?.isTypeOnly &&
        (!clause || clause.name || !pureTypeNamed(clause.namedBindings))
      )
        literalOrFail(node.moduleSpecifier);
      return;
    }
    if (ts.isExportDeclaration(node)) {
      const clause = node.exportClause;
      const pure =
        clause &&
        ts.isNamedExports(clause) &&
        clause.elements.length > 0 &&
        clause.elements.every((element) => element.isTypeOnly);
      if (!node.isTypeOnly && !pure) literalOrFail(node.moduleSpecifier);
      return;
    }
    if (ts.isImportEqualsDeclaration(node)) {
      if (
        !node.isTypeOnly &&
        ts.isExternalModuleReference(node.moduleReference)
      )
        literalOrFail(node.moduleReference.expression);
      return;
    }
    if (ts.isCallExpression(node)) {
      if (
        node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === 'require')
      )
        literalOrFail(node.arguments[0]);
    }
    // TS import-type nodes are not call expressions. Traversal never treats
    // their string literal itself as a runtime dependency.
    ts.forEachChild(node, visit);
  }
  visit(parsed);
}

const sample = 'packages/web/src/fixture.ts';
checkConsumer(
  sample,
  "import type { A } from '@aiostreams/core'; " +
    "import { type A, type B as B2 } from '@aiostreams/core'; " +
    "export type { A } from '@aiostreams/core'; " +
    "export { type A } from '@aiostreams/core'; " +
    "type T = import('@aiostreams/core').A; " +
    "import { LANGUAGES } from '@aiostreams/core/src/utils/language-list'; " +
    "const runtime = import('@aiostreams/core/src/utils/languages'); " +
    "import { HEADER_PRESETS } from '../../core/src/utils/http/header-presets.js';"
);
for (const code of [
  "import { x } from '@aiostreams/core';",
  "import { type A, x } from '@aiostreams/core/src/playback/backend';",
  "export * from '@aiostreams/core/src/playback/backend';",
  "import('@aiostreams/core/src/new-runtime');",
  "import('@aiostreams/core/src/' + moduleName);",
  "const modulePath = '@aiostreams/core/src/new-runtime'; import(modulePath);",
  "require('../../core/src/new-runtime');",
  "import '@aiostreams/core/src/side-effect';",
])
  assert.throws(() => checkConsumer(sample, code), /Unreviewed/);

const coreSample = 'packages/core/src/utils/languages.ts';
checkConsumer(
  coreSample,
  "import type { A } from 'pg'; " +
    "import { type A, type B } from 'pg'; " +
    "import { LANGUAGES } from './language-list.js'; " +
    "const presets = import('./http/header-presets.js');"
);
for (const code of [
  "import { Client } from 'pg';",
  "import './new-runtime.js';",
  "export * from '../playback/backend.js';",
  "const x = require('stremthru');",
  "const x = import('pg');",
  'const x = import(moduleName);',
  "import runtime = require('pg');",
])
  assert.throws(() => checkConsumer(coreSample, code), /Unreviewed/);

const files = execFileSync(
  'git',
  ['ls-files', '-z', '--', 'packages/web', 'packages/ui'],
  { cwd: root, encoding: 'utf8' }
)
  .split('\0')
  .filter(
    (file) =>
      /^packages\/(?:web|ui)\/(?:src\/.*|[^/]+)\.[cm]?[jt]sx?$/.test(file) &&
      !/\.(?:test|spec)\.[cm]?[jt]sx?$|\/(?:__tests__|__fixtures__)\//.test(
        file
      )
  );
assert.ok(files.length > 0, 'Missing checked-out browser consumers');
for (const file of [...files, ...webCoreRuntimeFiles])
  checkConsumer(file, readFileSync(path.join(root, file), 'utf8'));
console.log(
  'PASS core browser import boundary in ' +
    (files.length + webCoreRuntimeFiles.length) +
    ' real source/build files (including the shared core closure) plus AST regression fixtures'
);
