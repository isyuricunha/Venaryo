export const ALL_RELEASES = 'https://github.com/isyuricunha/Venaryo/releases';

type Product = 'desktop' | 'android' | 'tv';
export type Platform =
  | 'windows'
  | 'mac'
  | 'linux'
  | 'android'
  | 'android-tv'
  | 'lg'
  | 'samsung'
  | 'roku'
  | 'browser'
  | 'apple';
export type Category = 'computer' | 'mobile' | 'tv' | 'web';

export interface PublishedRelease {
  version: string;
  tag: string;
  url: string;
  publishedAt: string;
}

interface Release extends PublishedRelease {
  assets: Record<string, unknown>;
}

export interface DownloadFile {
  label: string;
  detail: string;
  kind: 'installer' | 'portable' | 'native';
  href?: string;
}

export function downloadLabel(
  file: DownloadFile,
  locale: 'en' | 'pt-br' = 'en'
): string {
  const prefix = locale === 'pt-br' ? 'Baixar ' : 'Download ';
  return file.label.startsWith(prefix) ? file.label : prefix + file.label;
}

export interface DownloadOption {
  platform: Platform;
  name: string;
  category: Category;
  app?: Product;
  release?: PublishedRelease;
  requirement: string;
  files: DownloadFile[];
  notes: string[];
  caveat?: string;
  guide: { label: string; href: string };
  checksumHref?: string;
}

export const CATEGORIES: Array<{ id: Category; name: string }> = [
  { id: 'computer', name: 'Computers' },
  { id: 'mobile', name: 'Phones and tablets' },
  { id: 'tv', name: 'TVs and streaming devices' },
  { id: 'web', name: 'Anywhere else' },
];

const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

/** A release from the Pages snapshot, not a guessed or rolling tag. */
function published(product: Product, value: unknown): Release | undefined {
  if (!object(value) || !object(value.assets)) return undefined;
  const { version, tag, url, publishedAt } = value;
  if (
    typeof version !== 'string' ||
    !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version) ||
    typeof tag !== 'string' ||
    typeof publishedAt !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(publishedAt) ||
    url !== `${ALL_RELEASES}/tag/${tag}`
  )
    return undefined;
  // Native TV releases use a dedicated shared version, while immutable mobile
  // and desktop archives also have an ordered server version/timestamp prefix.
  const suffix = `-${product}-v${version}`;
  if (
    tag !== `venaryo-${product}-v${version}` &&
    (product === 'tv' ||
      !tag.endsWith(suffix) ||
      !/^venaryo-v\d+\.\d+\.\d+\.\d{14}$/.test(tag.slice(0, -suffix.length)))
  )
    return undefined;
  return { version, tag, url, publishedAt, assets: value.assets };
}

function releaseFor(product: Product, data: unknown): Release | undefined {
  return object(data) && data.schemaVersion === 1 && object(data.latest)
    ? published(product, data.latest[product])
    : undefined;
}

/** Reject an absent asset and a URL not belonging to its verified release. */
function asset(release: Release | undefined, name: string): string | undefined {
  if (!release) return undefined;
  const url = `${ALL_RELEASES}/download/${release.tag}/${name}`;
  return release.assets[name] === url ? url : undefined;
}

function releaseInfo(
  release: Release | undefined
): PublishedRelease | undefined {
  if (!release) return undefined;
  const { version, tag, url, publishedAt } = release;
  return { version, tag, url, publishedAt };
}

function file(
  release: Release | undefined,
  name: string,
  label: string,
  detail: string,
  kind: DownloadFile['kind'] = 'installer'
): DownloadFile {
  return { label, detail, kind, href: asset(release, name) };
}

/** Project just the platform data on the server, leaving release history out of client JS. */
export function buildDownloads(snapshot: unknown): DownloadOption[] {
  const desktop = releaseFor('desktop', snapshot);
  const android = releaseFor('android', snapshot);
  const tv = releaseFor('tv', snapshot);

  function desktopFile(
    name: string,
    label: string,
    detail: string,
    kind?: DownloadFile['kind']
  ) {
    return file(desktop, `venaryo-desktop-${name}`, label, detail, kind);
  }

  function androidFile(abi: string, detail: string): DownloadFile {
    return file(android, `venaryo-android-${abi}.apk`, abi, detail);
  }

  function tvFile(name: string, label: string, detail: string): DownloadFile {
    return file(tv, name, label, detail, 'native');
  }

  const desktopRelease = releaseInfo(desktop);
  const androidRelease = releaseInfo(android);
  const tvRelease = releaseInfo(tv);
  const tvVersion = tv?.version ?? '';
  const checksumHref = asset(tv, 'SHA256SUMS');
  const tvAndroidNames = ['arm64-v8a', 'armeabi-v7a', 'universal'].map(
    (abi) => `venaryo-android-tv-${abi}-${tvVersion}.apk`
  );
  // Older grouped TV releases include only LG, Samsung and Roku. Do not
  // substitute a phone APK or advertise the Android TV edition until its
  // entire release and updater manifest are recorded in the snapshot.
  const androidTvRelease =
    asset(tv, 'android-tv-update.json') &&
    tvAndroidNames.every((name) => asset(tv, name))
      ? tv
      : undefined;
  const androidGuide = {
    label: 'Android installation guide',
    href: '/apps/android',
  };
  const desktopGuide = {
    label: 'Desktop installation guide',
    href: '/apps/desktop',
  };

  return [
    {
      platform: 'windows',
      name: 'Windows',
      category: 'computer',
      app: 'desktop',
      release: desktopRelease,
      requirement: 'Windows 10 or 11',
      files: [
        desktopFile('win-x64.exe', 'x64 installer', 'Intel or AMD PCs'),
        desktopFile(
          'win-arm64.exe',
          'ARM64 installer',
          'Snapdragon and other Arm PCs'
        ),
        desktopFile(
          'win-x64.zip',
          'x64 portable ZIP',
          'No installation',
          'portable'
        ),
        desktopFile(
          'win-arm64.zip',
          'ARM64 portable ZIP',
          'No installation',
          'portable'
        ),
      ],
      notes: [
        'Prefer the installer for Discord sign-in. The portable ZIP does not register the browser return link.',
      ],
      guide: desktopGuide,
    },
    {
      platform: 'mac',
      name: 'macOS',
      category: 'computer',
      app: 'desktop',
      release: desktopRelease,
      requirement: 'Apple silicon or Intel Macs',
      files: [
        desktopFile(
          'osx-arm64.pkg',
          'Apple silicon installer',
          'Macs with an Apple chip'
        ),
        desktopFile('osx-x64.pkg', 'Intel installer', 'Intel Macs'),
        desktopFile(
          'osx-arm64.zip',
          'Apple silicon ZIP',
          'Portable archive',
          'portable'
        ),
        desktopFile('osx-x64.zip', 'Intel ZIP', 'Portable archive', 'portable'),
      ],
      notes: [
        'Check About This Mac for your chip type. Follow the release instructions and your Mac’s security policy.',
      ],
      guide: desktopGuide,
    },
    {
      platform: 'linux',
      name: 'Linux',
      category: 'computer',
      app: 'desktop',
      release: desktopRelease,
      requirement: '64-bit x64 or ARM64 Linux',
      files: [
        desktopFile('linux-x64.AppImage', 'x64 AppImage', 'Intel or AMD PCs'),
        desktopFile('linux-arm64.AppImage', 'ARM64 AppImage', 'Arm computers'),
        desktopFile('linux-x64.deb', 'x64 Debian package', 'Debian and Ubuntu'),
        desktopFile(
          'linux-arm64.deb',
          'ARM64 Debian package',
          'Debian and Ubuntu on Arm'
        ),
      ],
      notes: [
        'Make an AppImage executable before opening it; it uses the Desktop update feed. Install newer Debian packages over the existing installation.',
      ],
      guide: desktopGuide,
    },
    {
      platform: 'android',
      name: 'Android',
      category: 'mobile',
      app: 'android',
      release: androidRelease,
      requirement: 'Compatible Android phones and tablets',
      files: [
        androidFile('arm64-v8a', '64-bit ARM operating system'),
        androidFile('armeabi-v7a', '32-bit ARM operating system'),
        androidFile('x86_64', '64-bit x86 devices or emulators'),
      ],
      notes: [
        'Most recent phones use arm64-v8a. Choose the APK matching your device’s operating system.',
      ],
      guide: androidGuide,
    },
    {
      platform: 'apple',
      name: 'iPhone and iPad',
      category: 'mobile',
      requirement: 'Safari or a compatible Jellyfin client',
      files: [],
      notes: [
        'Open the address of your own Venaryo server in a browser, or use its supported Jellyfin connection. There is no native iOS installer.',
      ],
      guide: { label: 'Connect a Jellyfin app', href: '/apps/jellyfin' },
    },
    {
      platform: 'android-tv',
      name: 'Android TV, TV Box and Fire TV',
      category: 'tv',
      app: 'tv',
      release: releaseInfo(androidTvRelease),
      requirement:
        'Android 7+ on ARM; compatible Android-based Fire OS, not Vega OS',
      files: [
        file(
          androidTvRelease,
          tvAndroidNames[0],
          'arm64-v8a',
          '64-bit ARM operating system'
        ),
        file(
          androidTvRelease,
          tvAndroidNames[1],
          'armeabi-v7a',
          '32-bit ARM operating system'
        ),
        file(
          androidTvRelease,
          tvAndroidNames[2],
          'Universal ARM',
          'Includes both ARM architectures'
        ),
      ],
      notes: [
        'Dedicated remote-friendly TV edition with its own app identity and TV update channel. Choose the TV operating system’s architecture, not just its CPU. Universal includes ARMv7 and ARM64, not x86 or Vega OS.',
        ...(!androidTvRelease
          ? [
              'No dedicated TV APK is recorded in this release snapshot. Existing compatible mobile Android installations can keep using their normal updates.',
            ]
          : []),
      ],
      caveat:
        'Designed for low-powered ARM TV devices; actual memory, resolutions, codecs and playback performance depend on the hardware.',
      checksumHref: androidTvRelease ? checksumHref : undefined,
      guide: {
        label: 'Android TV installation guide',
        href: '/apps/android#on-a-tv',
      },
    },
    {
      platform: 'lg',
      name: 'LG webOS',
      category: 'tv',
      app: 'tv',
      release: tvRelease,
      requirement: 'Targets webOS 23 or later',
      files: [
        tvFile(
          `venaryo-webos-${tvVersion}.ipk`,
          'Download IPK',
          'Native LG package'
        ),
      ],
      notes: [
        'Install with Developer Mode and the webOS CLI. Keep Developer Mode active to retain sideloaded apps.',
      ],
      caveat: 'Physical TV model compatibility has not been certified.',
      guide: { label: 'LG installation guide', href: '/apps/smart-tv#lg-tvs' },
      checksumHref,
    },
    {
      platform: 'samsung',
      name: 'Samsung Tizen',
      category: 'tv',
      app: 'tv',
      release: tvRelease,
      requirement: 'Targets Tizen 7 or later',
      files: [
        tvFile(
          `venaryo-tizen-${tvVersion}-unsigned.wgt`,
          'Download WGT',
          'Unsigned native Samsung package'
        ),
      ],
      notes: [
        'Use Tizen Studio to sign the widget for your TV, then install the signed package.',
      ],
      caveat:
        'An unsigned WGT cannot be installed as-is. Physical TV model compatibility has not been certified.',
      guide: {
        label: 'Samsung installation guide',
        href: '/apps/smart-tv#samsung-tvs',
      },
      checksumHref,
    },
    {
      platform: 'roku',
      name: 'Roku',
      category: 'tv',
      app: 'tv',
      release: tvRelease,
      requirement: 'Roku TV, stick or streaming player in Developer Mode',
      files: [
        tvFile(
          `venaryo-roku-${tvVersion}.zip`,
          'Download Roku ZIP',
          'Native Roku package'
        ),
      ],
      notes: [
        'Upload the ZIP intact through the Roku development installer. Only one sideloaded app can be installed at a time.',
      ],
      caveat: 'Physical Roku model compatibility has not been certified.',
      guide: { label: 'Roku installation guide', href: '/apps/smart-tv#roku' },
      checksumHref,
    },
    {
      platform: 'browser',
      name: 'Any browser',
      category: 'web',
      requirement: 'Nothing to install',
      files: [],
      notes: [
        'Open the web player address provided by your Venaryo server operator. No separate public web player is required.',
      ],
      guide: { label: 'Connect in a browser', href: '/apps#in-a-browser' },
    },
  ];
}
