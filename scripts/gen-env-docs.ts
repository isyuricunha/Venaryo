/**
 * Generates the runtime-config portion of the environment-variable reference
 * doc directly from the live config schemas, so the doc can never drift from
 * `packages/core/src/config/schema/*`.
 *
 * Output is written between the marker comments in
 * `packages/docs/content/docs/configuration/environment-variables.mdx`. Content
 * above/below the markers (the hand-written intro, the bootstrap table, etc.) is
 * preserved verbatim.
 *
 * Wired into the docs build via the root `gen:env-docs` script. Run manually
 * with: `pnpm run gen:env-docs`.
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import {
  bootstrapCoverage,
  extractBootstrapTables,
  loadRuntimeTranslations,
  runtimeCoverage,
  type RuntimeTranslations,
} from './env-docs-i18n.js';

// The config index pulls in `bootstrap` -> `env.ts`, whose envalid schema
// requires BASE_URL and SECRET_KEY. We only need the static schema objects, so
// satisfy the validator with throwaway values before importing.
process.env.BASE_URL ??= 'http://localhost:3000';
process.env.SECRET_KEY ??=
  '0000000000000000000000000000000000000000000000000000000000000000';

const { runtimeSchemas, describeSettings } =
  await import('../packages/core/src/config/index.js');
const { isRuntimeConfigField, resolveDescription } =
  await import('../packages/core/src/config/types.js');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DOC_PATH = path.resolve(
  __dirname,
  '../packages/docs/content/docs/configuration/environment-variables.mdx'
);
const PT_DOC_PATH = DOC_PATH.replace(/\.mdx$/, '.pt-br.mdx');
const PT_TEMPLATE_PATH = path.resolve(
  path.dirname(DOC_PATH),
  '../../environment-variables.pt-br.template.mdx'
);
const PT_MAP_PATH = path.resolve(__dirname, 'env-docs.pt-br.json');
interface TranslationMap {
  bootstrapSourceSha256: string;
  bootstrap: Record<string, string>;
  runtime: RuntimeTranslations;
}
const PT_GROUPS: Record<string, string> = {
  Core: 'Núcleo',
  Network: 'Rede',
  Content: 'Conteúdo',
  Limits: 'Limites',
  Other: 'Outros',
};
const PT_SECTIONS: Record<string, string> = {
  General: 'Geral',
  Branding: 'Identidade visual',
  Templates: 'Modelos',
  Metadata: 'Metadados',
  Logging: 'Logs',
  'Rate Limits': 'Limites de requisições',
  Services: 'Serviços',
  Presets: 'Predefinições',
  'Built-ins': 'Integrados',
  Posters: 'Capas',
  Resources: 'Recursos',
  'User Limits': 'Limites por usuário',
  Recursion: 'Recursão',
  Tasks: 'Tarefas',
};
const BEGIN = '{/* BEGIN GENERATED ENV REFERENCE */}';
const END = '{/* END GENERATED ENV REFERENCE */}';

/**
 * Mirrors `packages/frontend/src/app/dashboard/settings/tabs.config.ts` so the
 * generated doc is grouped/ordered/labelled the same way as the dashboard
 * Settings UI. Keep in sync if the tab manifest changes.
 */
const TAB_MANIFEST: Record<
  string,
  { label: string; group: string; order: number }
> = {
  api: { label: 'General', group: 'Core', order: 1 },
  oidc: { label: 'SSO / OIDC', group: 'Core', order: 2 },
  branding: { label: 'Branding', group: 'Core', order: 2 },
  templates: { label: 'Templates', group: 'Core', order: 3 },
  metadata: { label: 'Metadata', group: 'Core', order: 4 },
  logging: { label: 'Logging', group: 'Core', order: 5 },
  http: { label: 'HTTP', group: 'Network', order: 6 },
  proxy: { label: 'Proxy', group: 'Network', order: 7 },
  rateLimits: { label: 'Rate Limits', group: 'Network', order: 9 },
  services: { label: 'Services', group: 'Content', order: 10 },
  presets: { label: 'Presets', group: 'Content', order: 11 },
  builtins: { label: 'Built-ins', group: 'Content', order: 12 },
  poster: { label: 'Posters', group: 'Content', order: 13 },
  resources: { label: 'Resources', group: 'Content', order: 14 },
  userLimits: { label: 'User Limits', group: 'Limits', order: 15 },
  recursion: { label: 'Recursion', group: 'Limits', order: 16 },
  tasks: { label: 'Tasks', group: 'Limits', order: 17 },
};
const GROUP_ORDER = ['Core', 'Network', 'Content', 'Limits', 'Other'];

const ACRONYMS: Record<string, string> = {
  api: 'API',
  url: 'URL',
  uri: 'URI',
  id: 'ID',
  ip: 'IP',
  ui: 'UI',
  sel: 'SEL',
  http: 'HTTP',
  https: 'HTTPS',
  nzb: 'NZB',
  tmdb: 'TMDB',
  tvdb: 'TVDB',
  rpdb: 'RPDB',
  remuxdb: 'RemuxDB',
  oauth: 'OAuth',
  oidc: 'OIDC',
  sso: 'SSO',
  gdrive: 'GDrive',
  ttl: 'TTL',
  nab: 'NAB',
  db: 'DB',
  m3u: 'M3U',
  qbittorrent: 'qBittorrent',
};

function humanise(s: string): string {
  if (!s) return '';
  const tokens = s
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/[\s\-_]+/)
    .filter(Boolean);
  return tokens
    .map((t) => {
      const lower = t.toLowerCase();
      if (ACRONYMS[lower]) return ACRONYMS[lower];
      return lower.charAt(0).toUpperCase() + lower.slice(1);
    })
    .join(' ');
}

function tabFor(section: string) {
  return (
    TAB_MANIFEST[section] ?? {
      label: humanise(section),
      group: 'Other',
      order: 999,
    }
  );
}

interface Leaf {
  /** Path segments within the section (excludes the section name). */
  sub: string[];
  field: any;
}

function collect(node: Record<string, any>, sub: string[], out: Leaf[]) {
  for (const [name, child] of Object.entries(node)) {
    const childSub = [...sub, name];
    if (isRuntimeConfigField(child)) {
      if (child.deprecated) continue;
      out.push({ sub: childSub, field: child });
    } else {
      collect(child as Record<string, any>, childSub, out);
    }
  }
}

// MDX parses `{` as an expression and `<` as JSX inside table cells, and `|`
// terminates a cell. Plain markdown backslash-escaping does not work in MDX, so
// neutralise the significant characters with HTML entities — but ONLY outside
// inline-code spans. MDX keeps inline code literal (no JSX/expression parsing
// and no entity decoding), so escaping inside backticks would render the raw
// entity text. Within code we still neutralise `|` since it breaks the table.
function mdEscape(s: string): string {
  const oneLine = s.replace(/\r?\n/g, ' ').trim();
  return oneLine
    .split(/(`[^`]*`)/)
    .map((part) => {
      if (part.startsWith('`') && part.endsWith('`')) {
        return part.replace(/\|/g, '\\|');
      }
      return part
        .replace(/\|/g, '\\|')
        .replace(/\{/g, '&#123;')
        .replace(/\}/g, '&#125;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
    })
    .join('');
}

function fmtDefault(field: any, pt = false): string {
  if (field.secret) return pt ? '*(não definido)*' : '*(unset)*';
  const d = field.default;
  if (d === null || d === undefined || d === '') return '—';
  if (typeof d === 'string') return '`' + d + '`';
  if (typeof d === 'boolean' || typeof d === 'number') return '`' + d + '`';
  const json = JSON.stringify(d);
  if (json === '{}' || json === '[]') return '—';
  return '`' + json + '`';
}

function main() {
  const hints = describeSettings();

  // Build: group -> section -> rows
  const sections = Object.entries(runtimeSchemas as Record<string, any>)
    .map(([section, tree]) => {
      const leaves: Leaf[] = [];
      collect(tree, [], leaves);
      return { section, tree, leaves, tab: tabFor(section) };
    })
    .sort((a, b) => {
      const ga = GROUP_ORDER.indexOf(a.tab.group);
      const gb = GROUP_ORDER.indexOf(b.tab.group);
      if (ga !== gb) return ga - gb;
      if (a.tab.order !== b.tab.order) return a.tab.order - b.tab.order;
      return a.section.localeCompare(b.section);
    });

  const catalog = sections.flatMap(({ section, leaves }) =>
    leaves.map(({ sub, field }) => ({
      key: `${section}.${sub.join('.')}`,
      env: Array.isArray(field.env) ? field.env[0] : (field.env ?? null),
      source: resolveDescription(field.description, 'env'),
    }))
  );
  if (process.argv.includes('--translation-catalog')) {
    console.log(JSON.stringify(catalog, null, 2));
    return;
  }
  const translations = JSON.parse(
    readFileSync(PT_MAP_PATH, 'utf8')
  ) as TranslationMap;
  const runtimeMap = loadRuntimeTranslations(
    translations.runtime,
    path.resolve(__dirname, 'env-docs-pt-br')
  );
  const runtime = runtimeCoverage(catalog, runtimeMap);
  const { translated, stale, unknown } = runtime;
  const english = readFileSync(DOC_PATH, 'utf8');
  const englishIntro = english.slice(0, english.indexOf(BEGIN)).trimEnd();
  const bootstrapCurrent =
    createHash('sha256').update(englishIntro).digest('hex') ===
    translations.bootstrapSourceSha256;
  const tableRows = extractBootstrapTables(englishIntro);
  const bootstrap = bootstrapCoverage(tableRows, translations.bootstrap);
  const complete =
    translated === catalog.length &&
    bootstrapCurrent &&
    bootstrap.missing.length === 0 &&
    bootstrap.unknown.length === 0 &&
    unknown.length === 0;
  const coverage = {
    runtime: {
      total: runtime.total,
      translated,
      missing: runtime.missing,
      stale: stale.length,
      unknown: unknown.length,
    },
    bootstrap: {
      total: bootstrap.total,
      translated: bootstrap.translated,
      missing: bootstrap.missing.length,
      unknown: bootstrap.unknown.length,
      current: bootstrapCurrent,
    },
    complete,
  };
  if (process.argv.includes('--translation-check')) {
    console.log(JSON.stringify(coverage));
    if (process.argv.includes('--require-complete') && !complete)
      process.exitCode = 1;
    return;
  }
  if (unknown.length || stale.length)
    console.warn(
      `PT-BR environment catalog: ${unknown.length} unknown and ${stale.length} changed source descriptions; changed entries use their current English source.`
    );

  function renderRuntime(pt: boolean) {
    const lines: string[] = [];
    lines.push(
      pt
        ? '{/* Seção gerada por scripts/gen-env-docs.ts a partir dos schemas. Não editar manualmente. */}'
        : '{/* This section is auto-generated by scripts/gen-env-docs.ts from the config schemas. Do not edit by hand — run `pnpm run gen:env-docs`. */}'
    );

    if (pt && translated !== catalog.length) {
      lines.push(
        `> Tradução das descrições: ${translated}/${catalog.length}. As demais descrições são exibidas no original em inglês. Nomes técnicos e rótulos correspondem ao painel; valores padrão e tipos provêm do mesmo schema em ambos os idiomas.`,
        ''
      );
    }
    let currentGroup = '';
    for (const { section, leaves, tab } of sections) {
      if (leaves.length === 0) continue;
      if (tab.group !== currentGroup) {
        currentGroup = tab.group;
        lines.push(
          `## ${pt && PT_GROUPS[currentGroup] ? PT_GROUPS[currentGroup] + ' [#' + currentGroup.toLowerCase() + ']' : currentGroup}`,
          ''
        );
      }
      lines.push(
        `### ${pt && PT_SECTIONS[tab.label] ? PT_SECTIONS[tab.label] + ' [#' + tab.label.toLowerCase().replace(/ +/g, '-') + ']' : tab.label}`,
        ''
      );

      // Group leaves by their immediate subsection (first sub segment when the
      // field is nested; "" for top-level fields).
      const bySub = new Map<string, Leaf[]>();
      for (const leaf of leaves) {
        const key = leaf.sub.length > 1 ? leaf.sub[0] : '';
        if (!bySub.has(key)) bySub.set(key, []);
        bySub.get(key)!.push(leaf);
      }

      const renderTable = (rows: Leaf[]) => {
        lines.push(
          pt
            ? '| Variável de ambiente | Configuração na UI | Tipo | Padrão | Descrição |'
            : '| Environment Variable | UI Setting | Type | Default | Description |',
          '| --- | --- | --- | --- | --- |'
        );
        for (const { sub, field } of rows) {
          const key = `${section}.${sub.join('.')}`;
          const hint = hints[key];
          const kind = hint?.kind ?? 'string';
          const flags: string[] = [];
          if (field.secret) flags.push(pt ? 'secreta' : 'secret');
          if (field.requiresRestart)
            flags.push(pt ? 'requer reinício' : 'restart required');
          const raw = resolveDescription(field.description, 'env');
          const candidate = pt && runtimeMap[key];
          const translatedDesc =
            candidate &&
            candidate.source === raw &&
            candidate.translation.trim();
          let desc =
            pt && !translatedDesc
              ? '*(em inglês)* ' + mdEscape(raw)
              : mdEscape(translatedDesc || raw);
          if (flags.length) desc += ` _(${flags.join(', ')})_`;
          const envName = Array.isArray(field.env)
            ? field.env[0]
            : field.env
              ? field.env
              : null;
          const envVar = envName ? '`' + envName + '`' : '—';
          const uiLabel = sub.map(humanise).join(' › ');
          lines.push(
            `| ${envVar} | ${uiLabel} | ${kind} | ${fmtDefault(field, pt)} | ${desc} |`
          );
        }
        lines.push('');
      };

      const top = bySub.get('') ?? [];
      if (top.length) renderTable(top);

      for (const [subKey, rows] of bySub) {
        if (subKey === '') continue;
        lines.push(`#### ${humanise(subKey)}`, '');
        renderTable(rows);
      }
    }

    return lines.join('\n').trimEnd();
  }
  const generated = renderRuntime(false);

  const doc = readFileSync(DOC_PATH, 'utf8');
  const bi = doc.indexOf(BEGIN);
  const ei = doc.indexOf(END);
  if (bi === -1 || ei === -1 || ei < bi) {
    throw new Error(
      `Could not find generation markers in ${DOC_PATH}. Expected:\n${BEGIN}\n...\n${END}`
    );
  }
  const before = doc.slice(0, bi + BEGIN.length);
  const after = doc.slice(ei);
  const next = `${before}\n\n${generated}\n\n${after}`;
  if (next !== doc) {
    writeFileSync(DOC_PATH, next);
    console.log(`Updated ${path.relative(process.cwd(), DOC_PATH)}`);
  } else {
    console.log('Env reference already up to date.');
  }
  let bootstrapMissing = 0;
  let localizedIntro: string;
  if (bootstrapCurrent) {
    const template = readFileSync(PT_TEMPLATE_PATH, 'utf8');
    localizedIntro = template.replace(
      /\{\/\* TABLE: ([^*]+) \*\/\}/g,
      (_, name: string) => {
        const rows = tableRows.get(name);
        if (!rows || rows.length < 2)
          throw new Error(`Missing source table: ${name}`);
        const header =
          rows[0].length === 2
            ? ['Modo', 'O que o fallback faz']
            : ['Variável', 'Padrão', 'Descrição'];
        const out = [
          header,
          rows[1],
          ...rows.slice(2).map((row) => {
            const key = row[0].replace(/^`|`$/g, '');
            const description = translations.bootstrap[key];
            if (!description) bootstrapMissing++;
            return [
              ...row.slice(0, -1),
              description ?? '*(em inglês)* ' + row.at(-1),
            ];
          }),
        ];
        return out.map((row) => '| ' + row.join(' | ') + ' |').join('\n');
      }
    );
  } else {
    localizedIntro =
      englishIntro.replace(
        /^---[\s\S]*?---/,
        '---\ntitle: Variáveis de ambiente\ndescription: Referência de inicialização e configurações em tempo de execução.\ntranslationIncomplete: true\n---\n\n> A seção de inicialização mudou no original; consulte o texto atualizado em inglês abaixo.\n'
      ) + `\n\n${BEGIN}\n\n${END}`;
  }
  const incomplete = !complete || bootstrapMissing > 0;
  const localized = localizedIntro
    .replace(
      'translationIncomplete: true',
      `translationIncomplete: ${incomplete}`
    )
    .replace(
      `${BEGIN}\n\n${END}`,
      `${BEGIN}\n\n${renderRuntime(true)}\n\n${END}`
    );
  writeFileSync(PT_DOC_PATH, localized);
  console.log(
    `PT-BR: ${translated}/${catalog.length} runtime descriptions translated, bootstrap ${bootstrapCurrent && !bootstrapMissing ? 'current' : 'requires review'}.`
  );
}

main();
