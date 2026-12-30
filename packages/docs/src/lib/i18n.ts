import { defineI18n } from 'fumadocs-core/i18n';
import { uiTranslations } from 'fumadocs-ui/i18n';

export type Locale = 'en' | 'pt-br';

// Explicit static routes are used instead of middleware: GitHub Pages does
// not run a Next.js server. Preserve existing English URLs without a prefix.
export const i18n = defineI18n({
  defaultLanguage: 'en',
  languages: ['en', 'pt-br'],
  hideLocale: 'default-locale',
});

export const translations = i18n
  .translations()
  .extend(uiTranslations())
  .add({
    en: { displayName: 'English' },
    'pt-br': {
      displayName: 'Português (Brasil)',
      'Ask AI(AI chat button)': 'Perguntar à IA',
      'Back to Home(404 page)': 'Voltar ao início',
      'Choose a language(language switcher)': 'Escolha o idioma',
      'Choose a language(language switcher)(aria-label)': 'Escolher idioma',
      'Close Banner(banner)(aria-label)': 'Fechar aviso',
      'Close Search(search dialog)(aria-label)': 'Fechar busca',
      'Close Sidebar(aria-label)': 'Fechar barra lateral',
      'Close Sidebar(sidebar)(aria-label)': 'Fechar barra lateral',
      'Collapse Sidebar(sidebar)(aria-label)': 'Recolher barra lateral',
      'Copied Anchor Link(heading anchor)(aria-label)': 'Link copiado',
      'Copied Link(accordion)(aria-label)': 'Link copiado',
      'Copied Markdown(page actions)': 'Markdown copiado',
      'Copied Text(code block)(aria-label)': 'Texto copiado',
      'Copy Anchor Link(heading anchor)(aria-label)': 'Copiar link direto',
      'Copy Link(accordion)(aria-label)': 'Copiar link',
      'Copy Markdown(page actions)': 'Copiar Markdown',
      'Copy Text(code block)(aria-label)': 'Copiar texto',
      'Dark(theme switcher)(aria-label)': 'Tema escuro',
      'Default(type table)': 'Padrão',
      'Edit on GitHub(edit page)': 'Editar no GitHub',
      'Hide Sidebar(sidebar)': 'Ocultar barra lateral',
      'Last updated on(page footer)': 'Última atualização em',
      'Layout Tab(layout tab trigger)': 'Aba',
      'Light(theme switcher)(aria-label)': 'Tema claro',
      'Next Page(pagination)': 'Próxima página',
      'No Headings(table of contents)': 'Sem seções',
      'No results found(search dialog)': 'Nenhum resultado encontrado',
      'On this page(table of contents)': 'Nesta página',
      'Open Search(search trigger)(aria-label)': 'Abrir busca',
      'Open Sidebar(sidebar)(aria-label)': 'Abrir barra lateral',
      'Open in ChatGPT(page actions)': 'Abrir no ChatGPT',
      'Open in Claude(page actions)': 'Abrir no Claude',
      'Open in Cursor(page actions)': 'Abrir no Cursor',
      'Open in GitHub(page actions)': 'Abrir no GitHub',
      'Open in Scira AI(page actions)': 'Abrir no Scira AI',
      'Open(page actions)': 'Abrir',
      'Page Not Found(404 page)': 'Página não encontrada',
      'Parameters(type table)': 'Parâmetros',
      'Previous Page(pagination)': 'Página anterior',
      'Prop(type table)': 'Propriedade',
      'Read {url}, I want to ask questions about it.(page actions)':
        'Leia {url}. Quero fazer perguntas sobre essa página.',
      'Returns(type table)': 'Retorna',
      'Search(search dialog)': 'Buscar',
      'Search(search trigger)': 'Buscar',
      'Show Sidebar(sidebar)': 'Mostrar barra lateral',
      'System(theme switcher)(aria-label)': 'Tema do sistema',
      'Table of Contents(inline table of contents)': 'Sumário',
      'The page you are looking for might have been removed, had its name changed, or is temporarily unavailable.(404 page)':
        'A página que você procura pode ter sido removida, renomeada ou estar temporariamente indisponível.',
      'Toggle Menu(mobile menu)(aria-label)': 'Alternar menu',
      'Toggle Theme(theme switcher)(aria-label)': 'Alternar tema',
      'Type(type table)': 'Tipo',
      'View as Markdown(page actions)': 'Ver como Markdown',
    },
  });

export const text = (locale: Locale, en: string, pt: string) =>
  locale === 'pt-br' ? pt : en;

export function localizedPath(path: string, locale: Locale): string {
  if (!path.startsWith('/') || path.startsWith('//')) return path;
  const unprefixed = path.replace(/^\/pt-br(?=\/|[?#]|$)/, '') || '/';
  return locale === 'pt-br'
    ? '/pt-br' + (unprefixed === '/' ? '' : unprefixed)
    : unprefixed;
}
