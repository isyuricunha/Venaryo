const REMOTE_ITEM = /^[0-9a-f]{32}$/;
const ANDROID_MOBILE_PACKAGE = 'io.github.isyuricunha.venaryo';

// User agents can be disguised. These checks only decide which control to
// show; they neither prove that the app is installed nor authorize access.
const TV_AGENTS = [
  /\b(?:smart[ -]*tv|android[ -]*tv|google[ -]*tv|fire[ -]*tv|amazonwebappplatform|cordova-amazon-fireos|leanback|tv[ -]*box)\b/i,
  /\b(?:hbbtv|web[o0]s(?:[.-]?tv)?|tizen|roku|netcast|crkey|chromecast|apple[ -]*tv\d*|opera tv|inettv|nettv)\b/i,
  /\b(?:vidaa|viera|bravia|vizio|nvidia shield|mi[ -]*box|droidlogic|xbox|playstation|nintendo)\b/i,
];
const FIRE_TV_MODEL = /\bAFT[A-Z0-9]{1,12}\b/;
const UNSUPPORTED_PLATFORM =
  /\b(?:iPhone|iPad|iPod|Crios|Fxios|Edgios|Windows Phone|CrOS)\b/i;
const CHROMIUM = /\b(?:Chrome|Chromium)\/\d/i;
type Platform = 'android' | 'windows' | 'macos' | 'linux';
type AppCandidate = {
  platform: Platform;
  guard?: 'tablet-touch' | 'not-ipad';
};

function appCandidate(userAgent: string): AppCandidate | undefined {
  if (
    !userAgent ||
    userAgent.length > 2048 ||
    TV_AGENTS.some((marker) => marker.test(userAgent)) ||
    FIRE_TV_MODEL.test(userAgent) ||
    UNSUPPORTED_PLATFORM.test(userAgent)
  )
    return;
  if (/\bAndroid\b/i.test(userAgent)) {
    // Android without a phone/tablet signal can be a TV or embedded browser.
    // Fire tablets identify themselves as KF...; Fire TVs as AFT....
    if (/\b(?:Mobile|Tablet|KF[A-Z0-9]{2,12})\b/i.test(userAgent))
      return { platform: 'android' };
    // Chromium's reduced UA omits both the model and Mobile on tablets.
    // Keep the control hidden until the browser reports touch input.
    if (CHROMIUM.test(userAgent))
      return { platform: 'android', guard: 'tablet-touch' };
    return;
  }
  if (/\bWindows NT\b/i.test(userAgent)) return { platform: 'windows' };
  if (/\bMacintosh\b[^)]*\bMac OS X\b/i.test(userAgent))
    return { platform: 'macos', guard: 'not-ipad' };
  if (/\bLinux (?:x86_64|aarch64)\b/i.test(userAgent))
    return { platform: 'linux' };
}

/** Never include the catalog share token, private API mount or session data. */
export function publicTitleActions(
  canonical: string,
  itemId: string,
  userAgent = ''
): {
  login: string;
  app?: AppCandidate & { href: string };
} {
  if (itemId.length !== 32 || !REMOTE_ITEM.test(itemId))
    throw Error('Invalid title identity');
  const login = '/jellyfin/web/?venaryoTitle=' + itemId;
  const candidate = appCandidate(userAgent);
  if (!candidate) return { login };
  let site: URL;
  try {
    site = new URL(canonical);
  } catch {
    return { login };
  }
  if (
    !['https:', 'http:'].includes(site.protocol) ||
    site.username ||
    site.password ||
    site.search ||
    site.hash
  )
    return { login };
  const target =
    '//item/' +
    itemId +
    '?server=' +
    encodeURIComponent(site.origin) +
    '&shared=1';
  const href =
    candidate.platform === 'android' && CHROMIUM.test(userAgent)
      ? 'intent:' +
        target +
        '#Intent;scheme=aiostreams;package=' +
        ANDROID_MOBILE_PACKAGE +
        ';S.browser_fallback_url=' +
        encodeURIComponent(site.origin + login) +
        ';end'
      : 'aiostreams:' + target;
  return { login, app: { ...candidate, href } };
}
