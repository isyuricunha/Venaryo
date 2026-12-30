import {
  DesktopLanguageSwitch,
  LanguageSwitch,
  LanguageSwitchText,
} from '@/components/language-switch';
import { localizedPath, text, type Locale } from './i18n';
import type { BaseLayoutProps, LinkItemType } from 'fumadocs-ui/layouts/shared';

export const gitConfig = {
  user: 'isyuricunha',
  repo: 'Venaryo',
  branch: 'Venaryo',
};

export function sidebarLinks(
  crossLink: LinkItemType,
  locale: Locale = 'en'
): LinkItemType[] {
  return [
    crossLink,
    {
      type: 'main',
      text: text(locale, 'Downloads', 'Downloads'),
      url: localizedPath('/download', locale),
    },
    {
      type: 'main',
      text: text(locale, 'Project credits', 'Créditos do projeto'),
      url: localizedPath('/credits', locale),
    },
  ];
}

export function baseOptions(
  locale: Locale = 'en',
  home = false
): BaseLayoutProps {
  return {
    slots: {
      languageSelect: {
        root: home ? DesktopLanguageSwitch : LanguageSwitch,
        text: LanguageSwitchText,
      },
    },
    nav: {
      url: localizedPath('/', locale),
      children: home ? <LanguageSwitch className="lg:hidden" /> : undefined,
      title: (
        <>
          <svg
            aria-hidden="true"
            viewBox="0 0 420 420"
            className="size-6 shrink-0"
            fill="currentColor"
          >
            <path d="M13 59 H114 Q133 59 143 79 L289 342 Q280 361 253 361 H171 Q150 361 138 339 L2 76 Q-4 59 13 59 Z M220 198 L277 82 Q288 59 310 59 H405 Q424 59 417 76 L297 326 Z" />
          </svg>
          Venaryo
        </>
      ),
    },
    githubUrl: `https://github.com/${gitConfig.user}/${gitConfig.repo}`,
    links: [
      {
        type: 'main',
        text: text(locale, 'Guides', 'Guias'),
        url: localizedPath('/getting-started', locale),
        active: 'none',
      },
      {
        type: 'main',
        text: text(locale, 'Downloads', 'Downloads'),
        url: localizedPath('/download', locale),
      },
      {
        type: 'main',
        text: text(locale, 'Releases', 'Versões'),
        url: localizedPath('/changelog', locale),
      },
    ],
  };
}
