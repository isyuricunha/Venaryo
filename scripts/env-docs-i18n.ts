import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

export interface RuntimeDescription {
  key: string;
  env: string | null;
  source: string;
}
export interface Translation {
  source: string;
  translation: string;
}
export type RuntimeTranslations = Record<string, Translation>;

/** Stable keys, not environment variable names (some fields have no env alias). */
export function mergeRuntimeTranslations(
  ...fragments: unknown[]
): RuntimeTranslations {
  const result = Object.create(null) as RuntimeTranslations;
  for (const fragment of fragments) {
    if (!fragment || typeof fragment !== 'object' || Array.isArray(fragment))
      throw new Error('Invalid environment translation fragment');
    for (const [key, entry] of Object.entries(fragment)) {
      if (Object.hasOwn(result, key))
        throw new Error(`Duplicate environment translation: ${key}`);
      if (
        !entry ||
        typeof entry !== 'object' ||
        typeof entry.source !== 'string' ||
        typeof entry.translation !== 'string' ||
        !entry.translation.trim()
      )
        throw new Error(`Invalid environment translation: ${key}`);
      result[key] = { source: entry.source, translation: entry.translation };
    }
  }
  return result;
}

export function loadRuntimeTranslations(
  base: unknown,
  dir: string
): RuntimeTranslations {
  const files = existsSync(dir)
    ? readdirSync(dir)
        .filter((file) => /^runtime-\d+-\d+\.json$/.test(file))
        .sort()
    : [];
  return mergeRuntimeTranslations(
    base,
    ...files.map((file) => JSON.parse(readFileSync(join(dir, file), 'utf8')))
  );
}

export function runtimeCoverage(
  catalog: RuntimeDescription[],
  translations: RuntimeTranslations
) {
  const keys = new Set(catalog.map((row) => row.key));
  if (keys.size !== catalog.length)
    throw new Error('Duplicate runtime schema key');
  const unknown = Object.keys(translations).filter((key) => !keys.has(key));
  const stale = catalog
    .filter(
      (row) =>
        translations[row.key] && translations[row.key].source !== row.source
    )
    .map((row) => row.key);
  const translated = catalog.filter(
    (row) => translations[row.key]?.source === row.source
  ).length;
  return {
    total: catalog.length,
    translated,
    missing: catalog.length - translated,
    stale,
    unknown,
  };
}

/** Only tables in the hand-written English bootstrap/transport reference. */
export function extractBootstrapTables(
  englishIntro: string
): Map<string, string[][]> {
  const tables = new Map<string, string[][]>();
  let heading = '';
  let rows: string[][] = [];
  function finishTable() {
    if (rows.length) {
      if (tables.has(heading))
        throw new Error(`Duplicate bootstrap source table: ${heading}`);
      tables.set(heading, rows);
    }
    rows = [];
  }
  for (const line of englishIntro.split('\n')) {
    const h = /^####? (.+)$/.exec(line);
    if (h) {
      finishTable();
      heading = h[1];
    }
    if (line.startsWith('|'))
      rows.push(
        line
          .slice(1, -1)
          .split(/(?<!\\)\|/)
          .map((cell) => cell.trim())
      );
    else finishTable();
  }
  finishTable();
  return tables;
}
export function bootstrapCoverage(
  tables: Map<string, string[][]>,
  translations: Record<string, string>
) {
  const keys = new Set(
    [...tables.values()].flatMap((rows) =>
      rows.slice(2).map((row) => row[0].replace(/^`|`$/g, ''))
    )
  );
  const missing = [...keys].filter(
    (key) => typeof translations[key] !== 'string' || !translations[key].trim()
  );
  const unknown = Object.keys(translations).filter((key) => !keys.has(key));
  return {
    total: keys.size,
    translated: keys.size - missing.length,
    missing,
    unknown,
  };
}
