import {
  AUDIO_TYPES,
  getDb,
  sql,
  ownerScope,
  isOwner,
  JellyfinRepository,
  profileUserId,
  profilesOf,
  SUBTITLE_MODES,
  SUBTITLE_TYPES,
  type WatchScope,
} from '@aiostreams/core';
import { watchScopeOf, type JellyfinRequestContext } from './context.js';

/** The partition of everyone's defaults, which no profile id can take. */
const EVERYONE = '*';

const everyoneScope = (uuid: string): WatchScope => ({
  uuid,
  profile: EVERYONE,
});

export const everyoneUserId = (uuid: string) => profileUserId(uuid, EVERYONE);

/**
 * Whose preferences a request names, or null when the caller may not change
 * them. The owner may name any profile and everyone; anyone may read
 * everyone's, and any other id is the caller's own.
 */
export function prefsScope(
  ctx: JellyfinRequestContext,
  userId: string | undefined,
  write: boolean
): WatchScope | null {
  const wanted = userId?.replace(/-/g, '').toLowerCase();
  if (!wanted || wanted === ctx.userId) return ctx.watch;
  if (wanted === everyoneUserId(ctx.uuid)) {
    return write && !isOwner(ctx.profile) ? null : everyoneScope(ctx.uuid);
  }
  if (!isOwner(ctx.profile)) return ctx.watch;
  const profile = profilesOf(ctx.userData).find(
    (p) => profileUserId(ctx.uuid, p.id) === wanted
  );
  return profile ? watchScopeOf(ctx.uuid, profile) : ctx.watch;
}

export function userConfiguration() {
  return {
    AudioLanguagePreference: '',
    AudioLanguages: [] as string[],
    PlayDefaultAudioTrack: true,
    AudioTypes: [...AUDIO_TYPES] as string[],
    SubtitleLanguagePreference: '',
    SubtitleLanguages: [] as string[],
    SubtitleTypes: [...SUBTITLE_TYPES] as string[],
    ListPreferredSubtitlesOnly: true,
    DisplayMissingEpisodes: true,
    GroupedFolders: [],
    SubtitleMode: 'Default',
    DisplayCollectionsView: false,
    EnableLocalPassword: false,
    OrderedViews: [],
    LatestItemsExcludes: [],
    MyMediaExcludes: [],
    HidePlayedInLatest: true,
    RememberAudioSelections: true,
    RememberSubtitleSelections: true,
    EnableNextEpisodeAutoPlay: true,
    CastReceiverId: '',
  };
}

const isLanguage = (v: unknown) => typeof v === 'string' && v.length <= 16;
const isRanking = (all: readonly string[]) => (v: unknown) =>
  Array.isArray(v) &&
  v.length <= all.length &&
  new Set(v).size === v.length &&
  v.every((t) => all.includes(t));
const isLanguageList = (v: unknown) =>
  Array.isArray(v) && v.length <= 10 && v.every((l) => isLanguage(l) && l);

/** The playback preferences a user can set and this server keeps. */
const USER_PREFERENCES: Record<string, (value: unknown) => boolean> = {
  AudioLanguagePreference: isLanguage,
  AudioLanguages: isLanguageList,
  SubtitleLanguagePreference: isLanguage,
  SubtitleLanguages: isLanguageList,
  SubtitleMode: (v) => SUBTITLE_MODES.some((mode) => mode === v),
  SubtitleTypes: isRanking(SUBTITLE_TYPES),
  AudioTypes: isRanking(AUDIO_TYPES),
  ListPreferredSubtitlesOnly: (v) => typeof v === 'boolean',
  PlayDefaultAudioTrack: (v) => typeof v === 'boolean',
  RememberAudioSelections: (v) => typeof v === 'boolean',
  RememberSubtitleSelections: (v) => typeof v === 'boolean',
  EnableNextEpisodeAutoPlay: (v) => typeof v === 'boolean',
};

function userPreferences(body: unknown): Record<string, unknown> {
  const source = body && typeof body === 'object' ? body : {};
  return Object.fromEntries(
    Object.entries(source).filter(([key, value]) =>
      USER_PREFERENCES[key]?.(value)
    )
  );
}

const LANGUAGE_LISTS = [
  ['AudioLanguagePreference', 'AudioLanguages'],
  ['SubtitleLanguagePreference', 'SubtitleLanguages'],
] as const;

/**
 * Keeps each single language the first of its list. A client that only knows
 * the single one may send back the list it read, so a single language that
 * isn't that list's first is its choice, and goes to the front.
 */
function withLanguageLists(
  config: Record<string, unknown>,
  sent: Record<string, unknown>
): Record<string, unknown> {
  for (const [single, list] of LANGUAGE_LISTS) {
    if (!(single in sent) && !(list in sent)) continue;
    const languages = (config[list] as string[] | undefined) ?? [];
    const one = config[single] as string;
    if (single in sent && one !== (languages[0] ?? ''))
      config[list] = one ? [one, ...languages.filter((l) => l !== one)] : [];
    config[single] = (config[list] as string[] | undefined)?.[0] ?? '';
  }
  return config;
}

async function layers(scope: WatchScope) {
  const [everyone, own] = await Promise.all([
    scope.profile === EVERYONE
      ? null
      : JellyfinRepository.getUserConfiguration(everyoneScope(scope.uuid)),
    JellyfinRepository.getUserConfiguration(scope),
  ]);
  return { everyone: userPreferences(everyone), own: userPreferences(own) };
}

/** The preferences a scope has set or inherits, without the defaults. */
export async function storedPreferences(
  scope: WatchScope
): Promise<Record<string, unknown>> {
  const { everyone, own } = await layers(scope);
  return { ...everyone, ...own };
}

export async function storedUserConfiguration(scope: WatchScope) {
  return { ...userConfiguration(), ...(await storedPreferences(scope)) };
}

const same = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);

/** Keeps what differs from what the scope inherits, so a changed default still reaches it. */
export async function saveUserConfiguration(
  scope: WatchScope,
  body: unknown
): Promise<void> {
  const { everyone, own } = await layers(scope);
  const inherited: Record<string, unknown> = {
    ...userConfiguration(),
    ...everyone,
  };
  const sent = userPreferences(body);
  const next = withLanguageLists({ ...inherited, ...own, ...sent }, sent);
  await JellyfinRepository.setUserConfiguration(
    scope,
    Object.fromEntries(
      Object.entries(userPreferences(next)).filter(
        ([key, value]) => !same(value, inherited[key])
      )
    )
  );
}

const WEB_PREFS = 'aiostreams-web';

// Only the server-provisioned relation authorizes reading a source account.
// Never accept a parent UUID, display name or policy from the client.
export async function viewerIdentity(uuid: string) {
  return getDb().maybeOne<{
    source: string;
    name: string | null;
    recovery: number;
  }>(
    sql`SELECT u.parent_uuid AS source, CASE WHEN u.email IS NOT NULL AND u.discord_id IS NULL THEN 1 ELSE 0 END AS recovery,
      COALESCE(NULLIF(u.discord_username, ''), (
        SELECT p.alias FROM config_profiles p
        WHERE p.uuid = u.uuid AND p.alias = p.owner
        ORDER BY p.created_at LIMIT 1
      )) AS name
      FROM users u WHERE u.uuid = ${uuid} AND u.parent_uuid IS NOT NULL`
  );
}

/** The source account's live-inherited viewers, oldest first, by creation time. */
export async function linkedViewers(parentUuid: string) {
  return getDb().query<{
    uuid: string;
    name: string | null;
    email: string | null;
    discord: number;
  }>(
    sql`SELECT u.uuid,
      COALESCE(NULLIF(u.discord_username, ''), (
        SELECT p.alias FROM config_profiles p
        WHERE p.uuid = u.uuid AND p.alias = p.owner
        ORDER BY p.created_at LIMIT 1
      )) AS name,
      u.email,
      CASE WHEN u.discord_id IS NOT NULL THEN 1 ELSE 0 END AS discord
      FROM users u
      WHERE u.parent_uuid = ${parentUuid} AND u.legacy_disabled = 0
      ORDER BY u.created_at ASC`
  );
}

export async function viewerSettings(uuid: string) {
  const viewer = await viewerIdentity(uuid);
  if (!viewer) return null;
  const [own, everyone] = await Promise.all(
    [ownerScope(viewer.source), everyoneScope(viewer.source)].map(
      async (scope) => {
        const row = await JellyfinRepository.getDisplayPrefs(
          scope,
          WEB_PREFS,
          WEB_PREFS
        );
        return row?.CustomPrefs as Record<string, unknown> | undefined;
      }
    )
  );
  // The web store encodes true as '1' and an explicit built-in default as '~'.
  const flag = (key: string) => (own?.[key] ?? everyone?.[key]) === '1';
  return {
    name: viewer.name,
    emailRecovery: viewer.recovery === 1,
    managedVersions: {
      autoPlayFirst: flag('autoPlayFirst'),
      preloadVersions: flag('preloadVersions'),
    },
  };
}

export async function versionOverrides(
  uuid: string,
  id: string,
  client: string
) {
  if (id !== WEB_PREFS || client !== WEB_PREFS) return {};
  const viewer = await viewerSettings(uuid);
  if (!viewer) return {};
  return {
    autoPlayFirst: viewer.managedVersions.autoPlayFirst ? '1' : '0',
    preloadVersions: viewer.managedVersions.preloadVersions ? '1' : '0',
  };
}

export async function writableDisplayPrefs(
  uuid: string,
  id: string,
  client: string,
  body: Record<string, unknown>
) {
  if (
    id !== WEB_PREFS ||
    client !== WEB_PREFS ||
    !body.CustomPrefs ||
    typeof body.CustomPrefs !== 'object' ||
    !(await viewerIdentity(uuid))
  )
    return body;
  const prefs = { ...body.CustomPrefs } as Record<string, unknown>;
  delete prefs.autoPlayFirst;
  delete prefs.preloadVersions;
  return { ...body, CustomPrefs: prefs };
}
