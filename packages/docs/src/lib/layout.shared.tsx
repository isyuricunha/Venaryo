import type { BaseLayoutProps, LinkItemType } from 'fumadocs-ui/layouts/shared';

export const gitConfig = {
  user: 'isyuricunha',
  repo: 'Venaryo',
  branch: 'Venaryo',
};

export function sidebarLinks(crossLink: LinkItemType): LinkItemType[] {
  return [
    crossLink,
    { type: 'main', text: 'Downloads', url: '/download' },
    { type: 'main', text: 'Project credits', url: '/credits' },
  ];
}

export function baseOptions(): BaseLayoutProps {
  return {
    nav: {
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
      { type: 'main', text: 'Guides', url: '/getting-started', active: 'none' },
      { type: 'main', text: 'Downloads', url: '/download' },
      { type: 'main', text: 'Releases', url: '/changelog' },
    ],
  };
}
