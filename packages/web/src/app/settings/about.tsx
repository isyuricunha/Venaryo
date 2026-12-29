import { useQuery } from '@tanstack/react-query';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { Button } from '@aiostreams/ui/button';
import { Switch } from '@aiostreams/ui/switch';
import { useSession } from '@/lib/jellyfin/session';
import { isAndroidTvEdition } from '@/lib/android-tv';
import { settings, useSetting } from '@/lib/settings';
import { chooseUsageStats, usageStatsOffered } from '@/lib/usage-stats';
import { usageStatsText } from '@/components/shell/usage-stats';

import { useShellInfo, type ShellInfo } from '@/lib/hosts/shell';
import { serverAddress } from '@/lib/jellyfin/servers';
import { useServerInfo } from '@/lib/jellyfin/server-info';
import { LicensesSetting } from './_components/licenses';
import { SettingsCard, SettingsRow } from './_components/settings-card';
import { DOCS_URL } from './_components/common';

const REPO_URL = 'https://github.com/isyuricunha/Venaryo';

const release = REPO_URL + '/releases/download';
/* eslint-disable lingui/no-unlocalized-strings -- platform names, architectures and package formats */
const downloads = [
  ['Windows x64', 'venaryo-desktop/venaryo-desktop-win-x64.exe'],
  ['Windows ARM64', 'venaryo-desktop/venaryo-desktop-win-arm64.exe'],
  ['macOS Apple Silicon', 'venaryo-desktop/venaryo-desktop-osx-arm64.pkg'],
  ['macOS Intel', 'venaryo-desktop/venaryo-desktop-osx-x64.pkg'],
  [
    'Linux x64 · AppImage',
    'venaryo-desktop/venaryo-desktop-linux-x64.AppImage',
  ],
  [
    'Linux ARM64 · AppImage',
    'venaryo-desktop/venaryo-desktop-linux-arm64.AppImage',
  ],
  ['Android · ARM64', 'venaryo-android/venaryo-android-arm64-v8a.apk'],
  ['Android · ARMv7', 'venaryo-android/venaryo-android-armeabi-v7a.apk'],
  ['Android · x86_64', 'venaryo-android/venaryo-android-x86_64.apk'],
] as const;
const tvGuides = [
  ['Android TV', `${DOCS_URL}/download/#android-tv`],
  ['LG webOS · IPK', `${DOCS_URL}/apps/smart-tv/#lg-tvs`],
  ['Samsung Tizen · WGT', `${DOCS_URL}/apps/smart-tv/#samsung-tvs`],
  ['Roku · ZIP', `${DOCS_URL}/apps/smart-tv/#roku`],
] as const;
/* eslint-enable lingui/no-unlocalized-strings */

const links = () => [
  {
    name: t`Source code`,
    help: t`Where the app is made, and where to report a problem.`,
    url: REPO_URL,
  },
  {
    name: t`Documentation`,
    help: t`How to use the app and what each setting does.`,
    url: `${DOCS_URL}/apps/`,
  },
];

export function AboutSection() {
  const { client } = useSession();
  const shell = useShellInfo();
  const { version } = useServerInfo();
  const info = useQuery({
    queryKey: ['jf-system-info', client.base],
    queryFn: () =>
      client.get<{ ServerName?: string; Version?: string }>(
        '/System/Info/Public'
      ),
    staleTime: 5 * 60_000,
  });
  const rows: [string, string | null | undefined][] = [
    [
      t`Server`,
      info.data?.ServerName &&
        (version
          ? `${info.data.ServerName} (${version})`
          : info.data.ServerName),
    ],
    [t`Address`, serverAddress(client.base)],
    [t`Jellyfin API`, info.data?.Version],
    [t`Web app`, __APP_COMMIT__],
    ...(shell
      ? ([
          [
            shell.platform === 'android'
              ? isAndroidTvEdition()
                ? t`Android TV app`
                : t`Android app`
              : t`Desktop app`,
            shell.app,
          ],
          ...(shell.player && !shell.mpv
            ? [[t`Player`, shell.player]]
            : [
                ['mpv', shell.mpv],
                ['FFmpeg', shell.ffmpeg],
              ]),
          ...(shell.engine ? [[t`Stream engine`, shell.engine]] : []),
        ] as [string, string | null][])
      : []),
  ];
  return (
    <>
      <SettingsCard>
        {rows.map(([label, value]) => (
          <SettingsRow key={label} label={label}>
            <span className="break-all text-sm text-[--muted]">
              {value || '…'}
            </span>
          </SettingsRow>
        ))}
        <details className="px-4 py-3">
          <summary className="cursor-pointer text-sm font-medium">
            <Trans>Download Venaryo</Trans>
          </summary>
          {downloads.map(([label, asset]) => (
            <SettingsRow key={asset} label={label}>
              <Button
                intent="gray-outline"
                className="w-full rounded-full sm:w-auto"
                onClick={() =>
                  window.open(
                    `${release}/${asset}`,
                    '_blank',
                    'noopener,noreferrer'
                  )
                }
              >
                <Trans>Download</Trans>
              </Button>
            </SettingsRow>
          ))}
          {tvGuides.map(([label, guide]) => (
            <SettingsRow key={guide} label={label}>
              <Button
                intent="gray-outline"
                className="w-full rounded-full sm:w-auto"
                onClick={() =>
                  window.open(guide, '_blank', 'noopener,noreferrer')
                }
              >
                <Trans>Documentation</Trans>
              </Button>
            </SettingsRow>
          ))}
        </details>
        {links().map((link) => (
          <SettingsRow key={link.name} label={link.name} help={link.help}>
            <Button
              intent="gray-outline"
              className="w-full rounded-full sm:w-auto"
              onClick={() => window.open(link.url, '_blank', 'noopener')}
            >
              <Trans>Visit</Trans>
            </Button>
          </SettingsRow>
        ))}
      </SettingsCard>
      {usageStatsOffered() && <UsageStatsCard />}
      <SettingsCard
        name="credits"
        title={t({
          context: 'Projects the app is built on',
          message: 'Credits',
        })}
      >
        {credits(shell).map((credit) => (
          <SettingsRow key={credit.name} label={credit.name} help={credit.help}>
            <Button
              intent="gray-outline"
              className="w-full rounded-full sm:w-auto"
              onClick={() => window.open(credit.url, '_blank', 'noopener')}
            >
              <Trans>Visit</Trans>
            </Button>
          </SettingsRow>
        ))}
        <LicensesSetting />
      </SettingsCard>
    </>
  );
}

function UsageStatsCard() {
  const [on] = useSetting(settings.app.usageStats);
  return (
    <SettingsCard name="usage-stats" title={t`Usage statistics`} holds="local">
      <Switch
        side="right"
        label={t`Send usage statistics`}
        help={usageStatsText()}
        value={on}
        onValueChange={chooseUsageStats}
      />
    </SettingsCard>
  );
}

function credits(
  shell: ShellInfo | null
): { name: string; help: string; url: string }[] {
  return [
    {
      // eslint-disable-next-line lingui/no-unlocalized-strings -- Project and author names.
      name: 'AIOStreams (Viren070)',
      help: t`The original project that Venaryo is based on.`,
      url: 'https://github.com/Viren070/AIOStreams',
    },
    {
      name: 'Seanime',
      help: t`The interface is built on its components.`,
      url: 'https://github.com/5rahim/seanime',
    },
    {
      name: 'Jellyfin',
      help: t`The API this app speaks.`,
      url: 'https://jellyfin.org',
    },
    ...(shell
      ? [
          { name: 'mpv', help: t`Plays the video.`, url: 'https://mpv.io' },
          {
            name: 'FFmpeg',
            help: t`Decodes what mpv plays.`,
            url: 'https://ffmpeg.org',
          },
        ]
      : []),
    ...(shell?.platform === 'macos'
      ? [
          {
            name: 'MPVKit',
            help: t`Its Metal and AVFoundation video outputs.`,
            url: 'https://github.com/edde746/MPVKit',
          },
        ]
      : []),
  ];
}
