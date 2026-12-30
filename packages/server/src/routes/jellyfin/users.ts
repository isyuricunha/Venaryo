import { withAvatar } from './avatar.js';
import {
  sourceOwner,
  viewerDenial,
  ViewerDenied,
} from '../../viewer-access.js';
import { Router, type Request, type Response } from 'express';
import {
  config as appConfig,
  createLogger,
  encryptString,
  getSimpleTextHash,
  isConfigUuid,
  isProfileLockHash,
  liveCatalogs,
  mintToken,
  readToken,
  DirectMediaSessionRepository,
  profileUserId,
  quickConnectBySecret,
  quickConnectConsume,
  resolveConfigAlias,
  serverId as instanceServerId,
  sessionKeyFor,
  msToTicks,
  WatchSessionRepository,
  watchDeviceMatches,
  buildMediaStreams,
  resolveByItem,
  resolveByPlaySession,
  subtitleFormatFor,
  type ClientInfo,
  type JellyfinMediaStream,
  isOwner,
  ownerOf,
  profileById,
  profilesOf,
  type Profile,
  type UserData,
  type WatchSessionRow,
} from '@aiostreams/core';
import {
  jf,
  jfOptional,
  param,
  profileByName,
  PIN_REQUIRED,
  lockTag,
  userUnlocks,
  watchScopeOf,
  qs,
  resolveConfig,
  resolvePickerAlias,
  type JellyfinRequestContext,
} from './context.js';
import { changeOwnPin, selfPinMinimum } from './profile-pin.js';
import { resolveQuickConnectApproval } from './quickconnect.js';
import { subtitleUrlFor, summaryItem } from './items.js';
import {
  everyoneUserId,
  viewerSettings,
  viewerIdentity,
  prefsScope,
  saveUserConfiguration,
  storedUserConfiguration,
  userConfiguration,
} from './preferences.js';
import { pickSource } from './playback.js';
import { serverName } from './system.js';
import { sessionIdOf } from './session-sockets.js';
import { controllableDevices, type RemoteDevice } from './remote.js';

const logger = createLogger('jellyfin');
const router: Router = Router({ mergeParams: true });

export function userPolicy(
  opts: { admin?: boolean; hidden?: boolean; forKey?: boolean } = {}
) {
  return {
    IsAdministrator: opts.admin ?? false,
    IsHidden: opts.hidden ?? false,
    EnableCollectionManagement: false,
    EnableSubtitleManagement: false,
    EnableLyricManagement: false,
    IsDisabled: false,
    BlockedTags: [],
    AllowedTags: [],
    EnableUserPreferenceAccess: true,
    AccessSchedules: [],
    BlockUnratedItems: [],
    EnableRemoteControlOfOtherUsers: false,
    EnableSharedDeviceControl: false,
    EnableRemoteAccess: true,
    EnableLiveTvManagement: false,
    EnableLiveTvAccess: false,
    EnableMediaPlayback: true,
    EnableAudioPlaybackTranscoding: false,
    EnableVideoPlaybackTranscoding: false,
    EnablePlaybackRemuxing: false,
    ForceRemoteSourceTranscoding: false,
    EnableContentDeletion: false,
    EnableContentDeletionFromFolders: [],
    EnableContentDownloading: true,
    EnableSyncTranscoding: false,
    EnableMediaConversion: false,
    EnabledDevices: [],
    EnableAllDevices: true,
    EnabledChannels: [],
    EnableAllChannels: true,
    EnabledFolders: [],
    EnableAllFolders: true,
    InvalidLoginAttemptCount: 0,
    LoginAttemptsBeforeLockout: -1,
    MaxActiveSessions: 0,
    EnablePublicSharing: false,
    BlockedMediaFolders: [],
    BlockedChannels: [],
    RemoteClientBitrateLimit: 0,
    AuthenticationProviderId:
      'Jellyfin.Server.Implementations.Users.DefaultAuthenticationProvider',
    PasswordResetProviderId:
      'Jellyfin.Server.Implementations.Users.DefaultPasswordResetProvider',
    // A key has no session to join a group with.
    SyncPlayAccess: opts.forKey ? 'None' : 'CreateAndJoinGroups',
  };
}

type Faced = Pick<UserData, 'addonName'>;

export function profileName(userData: Faced, profile: Profile): string {
  return profile.name || userData.addonName || serverName();
}

/** Changes whenever the picture would, so a client drops its cached copy. */
function avatarTag(avatar: string | undefined): string | undefined {
  return avatar ? getSimpleTextHash(avatar).slice(0, 16) : undefined;
}

/** `forKey` rows make the owner the administrator an API key acts as. */
export function userDto(
  uuid: string,
  userData: Faced,
  profile: Profile,
  opts: {
    forKey?: boolean;
    self?: boolean;
    ownerName?: string | null;
    /** A linked account's own owner profile is not this instance's owner. */
    linked?: boolean;
  } = {}
) {
  const now = new Date().toISOString();
  const tag = avatarTag(profile.avatar);
  return {
    Name:
      (isOwner(profile) && opts.ownerName) || profileName(userData, profile),
    ServerId: instanceServerId(),
    ServerName: serverName(),
    Id: profileUserId(uuid, profile.id),
    ...(tag ? { PrimaryImageTag: tag } : {}),
    HasPassword: true,
    HasConfiguredPassword: true,
    HasConfiguredEasyPassword: false,
    EnableAutoLogin: !profile.lock,
    LastLoginDate: now,
    LastActivityDate: now,
    Configuration: userConfiguration(),
    aiostreams: {
      profile: profile.id,
      owner: isOwner(profile) && !opts.linked,
      everyone: everyoneUserId(uuid),
      ...(opts.self && profile.lock && isProfileLockHash(profile.lock)
        ? { selfPinMinimum: selfPinMinimum(profile) }
        : {}),
    },
    Policy: opts.forKey
      ? userPolicy({
          admin: isOwner(profile),
          hidden: profile.hidden,
          forKey: true,
        })
      : userPolicy(),
  };
}

/** Clients show Live TV to a user whose addons have a live catalog. */
async function withLiveTv<T extends { Policy: object }>(
  ctx: JellyfinRequestContext,
  user: T
): Promise<T> {
  const live = await ctx
    .engine()
    .then((engine) => liveCatalogs(engine).length > 0)
    .catch(() => false);
  return { ...user, Policy: { ...user.Policy, EnableLiveTvAccess: live } };
}

export function sessionInfo(
  uuid: string,
  userData: Faced,
  profile: Profile,
  client: ClientInfo,
  remoteIp: string | undefined
) {
  const now = new Date().toISOString();
  const userId = profileUserId(uuid, profile.id);
  return {
    PlayState: {
      CanSeek: true,
      IsPaused: false,
      IsMuted: false,
      RepeatMode: 'RepeatNone',
      PlaybackOrder: 'Default',
    },
    AdditionalUsers: [],
    Capabilities: {
      PlayableMediaTypes: ['Video'],
      SupportedCommands: [] as string[],
      SupportsMediaControl: false,
      SupportsPersistentIdentifier: false,
    },
    RemoteEndPoint: remoteIp ?? '',
    PlayableMediaTypes: ['Video'],
    Id: sessionIdOf(client, userId),
    UserId: userId,
    UserName: profileName(userData, profile),
    Client: client.name,
    LastActivityDate: now,
    LastPlaybackCheckIn: new Date(0).toISOString(),
    DeviceName: client.device,
    DeviceId: client.deviceId,
    ApplicationVersion: client.version,
    IsActive: true,
    SupportsMediaControl: false,
    SupportsRemoteControl: false,
    NowPlayingQueue: [],
    HasCustomDeviceName: false,
    ServerId: instanceServerId(),
    SupportedCommands: [] as string[],
  };
}

function clientOf(req: Request): ClientInfo {
  return (
    req.jfClient ?? {
      name: 'Unknown',
      device: 'Unknown',
      deviceId: 'unknown',
      version: '0',
    }
  );
}

async function signedInUser(uuid: string, userData: Faced, profile: Profile) {
  const user = userDto(uuid, userData, await withAvatar(uuid, profile), {
    self: true,
  });
  const viewer = await viewerSettings(uuid);
  const canCopyStream = sourceOwner(uuid, profile.id);
  if (!viewer)
    return { ...user, aiostreams: { ...user.aiostreams, canCopyStream } };
  return {
    ...user,
    Name: isOwner(profile) && viewer.name ? viewer.name : user.Name,
    aiostreams: {
      ...user.aiostreams,
      canCopyStream,
      canRecoverPassword:
        isOwner(profile) && viewer.emailRecovery && appConfig.mail.enabled,
      managedVersions: viewer.managedVersions,
    },
  };
}

export async function authenticationResult(
  req: Request,
  uuid: string,
  encryptedPassword: string,
  userData: UserData,
  profile: Profile,
  opts: { provedPassword?: boolean; inheritMediaSessionFrom?: string } = {}
) {
  const client = clientOf(req);
  const reason = viewerDenial(uuid, profile.id);
  if (reason) throw new ViewerDenied(reason);
  const identity = await signedInUser(uuid, userData, profile);
  // Switching a profile is not a fresh sign-in and must not revive logged-out media access.
  const session =
    opts.inheritMediaSessionFrom === undefined
      ? await DirectMediaSessionRepository.create(uuid, Date.now(), {
          profileId: profile.id,
          client: client.name,
          device: client.device,
          version: client.version,
        })
      : readToken(opts.inheritMediaSessionFrom)?.s;
  return {
    User: {
      ...identity,
      Configuration: await storedUserConfiguration(watchScopeOf(uuid, profile)),
    },
    SessionInfo: {
      ...sessionInfo(uuid, userData, profile, client, req.userIp),
      UserName: identity.Name,
    },
    AccessToken: mintToken({
      s: session,
      u: uuid,
      p: encryptedPassword,
      d: client.deviceId,
      k: profile.id || undefined,
      l: lockTag(profile) || undefined,
      ...(!isOwner(profile) && opts.provedPassword ? { o: 1 as const } : {}),
    }),
    ServerId: instanceServerId(),
  };
}

/** A hidden profile sees only itself; a hidden owner is only off the picker. */
export function listedFor(caller: Profile, profile: Profile): boolean {
  if (caller.id === profile.id) return true;
  return (isOwner(caller) || !caller.hidden) && !profile.hidden;
}

/** The owner first; an API key lists every profile it can act as. */
function allUsers(
  uuid: string,
  userData: UserData,
  caller: Profile,
  opts: { forKey?: boolean; ownerName?: string | null } = {}
) {
  return profilesOf(userData)
    .filter((p) => (opts.forKey ? isOwner(p) || !p.lock : listedFor(caller, p)))
    .map((p) => userDto(uuid, userData, p, opts));
}

/** A personal address lists its own profile, any other picker everyone not hidden. */
export function pickerListed(
  mount: PickerMount,
  userData: UserData
): Profile[] {
  return profilesOf(userData).filter((p) =>
    mount.profile
      ? p.id === mount.profile && !isOwner(p) && p.hidden
      : !p.hidden
  );
}

/**
 * The profile a sign-in named. The owner answers to its own name and to an
 * empty one; anything else must be another profile, since a picker posts back
 * the exact name it was shown.
 */
/** Resolves a profile by name; an empty name is the owner. Exported for the
 * Discord callback, which signs the user in on the owner profile. */
export function resolveSignIn(
  userData: UserData,
  name: string
): Profile | null {
  if (!name) return ownerOf(userData);
  const named = profileByName(userData, name);
  if (named) return named;
  const owner = ownerOf(userData);
  return name.trim().toLowerCase() ===
    profileName(userData, owner).toLowerCase()
    ? owner
    : null;
}

router.get(
  '/Users/Public',
  jfOptional(async (_req, res) => {
    // A picker or sign-in address never lists profiles: the sign-in form that
    // takes a profile name is the only entry, and the list would disclose who
    // else uses the instance to anyone who opens the address. Existing
    // clients authenticate by profile name with the profile PIN or the
    // configuration password, which the sign-in endpoint accepts unchanged.
    res.json([]);
  })
);

/** `Pw` may be `<password>/<pin>`; the whole value is tried first, so a password holding a slash works. */
async function checkPassword(
  uuid: string,
  pw: string
): Promise<{ encryptedPassword: string; pin: string } | null> {
  const slash = pw.lastIndexOf('/');
  const candidates: [string, string][] = [[pw, '']];
  if (slash > 0) candidates.push([pw.slice(0, slash), pw.slice(slash + 1)]);
  for (const [password, pin] of candidates) {
    const enc = encryptString(password);
    if (!enc.success || !enc.data) throw new Error('Encryption failure');
    if (await resolveConfig(uuid, enc.data))
      return { encryptedPassword: enc.data, pin };
  }
  return null;
}

/** A bare user name, alias or the uuid on a picker address; `<uuid or alias>/<user>` elsewhere. */
function parseSignIn(
  username: string,
  mount: { uuid: string } | undefined
): { account: string; profile: string } | null {
  if (mount) {
    if (username.includes('/')) return null;
    return isConfigUuid(username)
      ? { account: username, profile: '' }
      : { account: mount.uuid, profile: username };
  }
  const slash = username.lastIndexOf('/');
  return slash < 0
    ? { account: username, profile: '' }
    : {
        account: username.slice(0, slash),
        profile: username.slice(slash + 1),
      };
}

type PickerMount = NonNullable<Request['jfMount']>;

interface PickerTarget {
  userData: UserData;
  profile: Profile;
}

/** A personal address takes only its own profile's name, or none. */
async function pickerTarget(
  mount: PickerMount,
  name: string
): Promise<PickerTarget | null> {
  const userData = await resolveConfig(mount.uuid, mount.encryptedPassword);
  if (!userData) return null;
  if (!mount.profile) {
    const profile = profileByName(userData, name);
    return profile ? { userData, profile } : null;
  }
  const profile = profileById(userData, mount.profile);
  if (!profile || isOwner(profile) || !profile.hidden) return null;
  const wanted = name.trim().toLowerCase();
  return !wanted ||
    wanted === profile.id ||
    wanted === profile.name?.trim().toLowerCase()
    ? { userData, profile }
    : null;
}

/** Shorter PINs are too easy to guess once the picker address has leaked. */
const PIN_ONLY_PATTERN = /^\d{6,12}$/;

/** The picker address's credential stands in for the password. */
async function pinOnlySignIn(
  mount: PickerMount,
  target: PickerTarget,
  pin: string
): Promise<boolean> {
  if (!appConfig.jellyfin.pinSignIn || !PIN_ONLY_PATTERN.test(pin)) {
    return false;
  }
  return !!target.profile.lock && userUnlocks(mount.uuid, target.profile, pin);
}

router.post(
  '/Users/AuthenticateByName',
  jfOptional(async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const username = String(body.Username ?? body.username ?? '').trim();
    const pw = String(
      body.Pw ?? body.pw ?? body.Password ?? body.password ?? ''
    );
    const mount = req.jfMount;

    const named = parseSignIn(username, mount);
    if (!named) {
      res.status(401).json({ Message: 'Invalid username or password' });
      return;
    }
    const { account, profile: wanted } = named;
    if (!account) {
      res.status(401).json({
        Message: 'Username (configuration UUID or alias) is required',
      });
      return;
    }
    // An alias only stands in for the uuid; the password is still asked for.
    const uuid = isConfigUuid(account)
      ? account
      : (await resolveConfigAlias(account))?.uuid;
    if (!uuid || (mount && uuid.toLowerCase() !== mount.uuid.toLowerCase())) {
      res.status(401).json({ Message: 'Invalid username or password' });
      return;
    }
    const own = mount?.profile ? await pickerTarget(mount, wanted) : null;
    if (mount?.profile && !own) {
      res.status(401).json({ Message: 'Invalid username or password' });
      return;
    }
    const proven = await checkPassword(uuid, pw);
    if (!proven) {
      const byPin =
        own ?? (mount && wanted ? await pickerTarget(mount, wanted) : null);
      if (!mount || !byPin || !(await pinOnlySignIn(mount, byPin, pw))) {
        res.status(401).json({ Message: 'Invalid username or password' });
        return;
      }
      const client = clientOf(req);
      logger.info(
        {
          uuid: mount.uuid,
          profile: byPin.profile.id,
          client: client.name,
          device: client.device,
        },
        'jellyfin client authenticated with a pin'
      );
      res.json(
        await authenticationResult(
          req,
          mount.uuid,
          mount.encryptedPassword,
          byPin.userData,
          byPin.profile
        )
      );
      return;
    }
    const { encryptedPassword, pin } = proven;

    const userData = await resolveConfig(uuid, encryptedPassword);
    if (!userData) {
      res.status(401).json({ Message: 'Invalid username or password' });
      return;
    }
    // On a picker address the owner also answers to the alias, after the other profiles.
    const profile =
      own?.profile ??
      resolveSignIn(userData, wanted) ??
      (mount &&
      (await resolvePickerAlias(wanted))?.uuid.toLowerCase() ===
        uuid.toLowerCase()
        ? ownerOf(userData)
        : null);
    if (!profile) {
      res.status(401).json({ Message: 'Invalid username or password' });
      return;
    }
    if (!(await userUnlocks(uuid, profile, pin))) {
      res.status(401).json({ Message: PIN_REQUIRED });
      return;
    }
    const client = clientOf(req);
    logger.info(
      {
        uuid,
        profile: profile.id,
        client: client.name,
        device: client.device,
      },
      'jellyfin client authenticated'
    );
    res.json(
      await authenticationResult(
        req,
        uuid,
        encryptedPassword,
        userData,
        profile,
        {
          provedPassword: true,
        }
      )
    );
  })
);

router.post(
  '/Users/AuthenticateWithQuickConnect',
  jfOptional(async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const secret = String(body.Secret ?? body.secret ?? '');
    const entry = secret ? await quickConnectBySecret(secret) : null;
    if (!entry?.uuid || !entry.encryptedPassword) {
      res
        .status(401)
        .json({ Message: 'Quick Connect code has not been approved' });
      return;
    }
    // Check the current PIN before claiming the code. A temporarily busy
    // configuration leaves the approval available for a legitimate retry.
    const approved = await resolveQuickConnectApproval(entry, req.jfMount);
    if (!approved || !(await quickConnectConsume(entry))) {
      res
        .status(401)
        .json({ Message: 'Quick Connect approval is no longer valid' });
      return;
    }
    const { uuid, encryptedPassword, userData, profile } = approved;
    logger.info(
      {
        uuid: entry.uuid,
        profile: profile.id,
        client: entry.appName,
        device: entry.deviceName,
      },
      'quick connect sign-in'
    );
    res.json(
      await authenticationResult(
        req,
        uuid,
        encryptedPassword,
        userData,
        profile
      )
    );
  })
);

router.post('/Users/Me/Pin', jf(changeOwnPin));

router.get(
  '/Users/Me',
  jf(async (_req, res, ctx) => {
    if (ctx.apiKey) {
      res.status(400).json({ Message: 'API keys have no user' });
      return;
    }
    res.json({
      ...(await withLiveTv(
        ctx,
        await signedInUser(ctx.uuid, ctx.userData, ctx.profile)
      )),
      Configuration: await storedUserConfiguration(ctx.watch),
    });
  })
);
router.get(
  '/Users',
  jf(async (_req, res, ctx) => {
    res.json(
      allUsers(ctx.uuid, ctx.userData, ctx.profile, {
        forKey: !!ctx.apiKey,
        ownerName: ctx.apiKey
          ? undefined
          : (await viewerIdentity(ctx.uuid))?.name,
      })
    );
  })
);
router.get(
  '/Users/:userId',
  jf(async (req, res, ctx) => {
    const wanted = param(req, 'userId').toLowerCase();
    const found = profilesOf(ctx.userData).find(
      (p) =>
        profileUserId(ctx.uuid, p.id) === wanted &&
        (isOwner(ctx.profile) || listedFor(ctx.profile, p))
    );
    const profile = found ?? ctx.profile;
    res.json({
      ...(await withLiveTv(
        ctx,
        !ctx.apiKey && profile.id === ctx.profile.id
          ? await signedInUser(ctx.uuid, ctx.userData, profile)
          : userDto(ctx.uuid, ctx.userData, profile, { forKey: !!ctx.apiKey })
      )),
      Configuration: await storedUserConfiguration(
        watchScopeOf(ctx.uuid, profile)
      ),
    });
  })
);
router.get(
  '/Users/:userId/Configuration',
  jf(async (req, res, ctx) => {
    const scope = prefsScope(ctx, param(req, 'userId'), false)!;
    res.json(await storedUserConfiguration(scope));
  })
);
router.post(
  ['/Users/Configuration', '/Users/:userId/Configuration'],
  jf(async (req, res, ctx) => {
    const scope = prefsScope(ctx, param(req, 'userId'), true);
    if (!scope) {
      res.status(403).json({ Message: 'Only the owner sets these' });
      return;
    }
    await saveUserConfiguration(scope, req.body);
    res.status(204).end();
  })
);
router.post(
  [
    '/Users/Password',
    '/Users/:userId/Password',
    '/Users/:userId/Policy',
    '/Users/:userId/EasyPassword',
  ],
  jf(async (_req, res) => {
    res.status(204).end();
  })
);

const SESSIONS_LIMIT = 50;

/** The tracks of the version a session plays, while its memo lasts. */
async function playingStreams(
  ctx: JellyfinRequestContext,
  row: WatchSessionRow
): Promise<JellyfinMediaStream[] | undefined> {
  if (!row.playSessionId || !row.mediaSourceId) return undefined;
  const pointer = await resolveByPlaySession(row.playSessionId);
  if (!pointer?.scope || pointer.uuid !== ctx.uuid) return undefined;
  const memo = await resolveByItem(pointer.uuid, pointer.scope, pointer.itemId);
  if (!memo) return undefined;
  // The first version offered carries the item's id.
  const record = pickSource(
    memo,
    row.mediaSourceId === memo.itemId ? undefined : row.mediaSourceId
  );
  return record
    ? buildMediaStreams(record, {
        subtitleFormat: (ext) =>
          subtitleFormatFor(undefined, ctx.client.name, ext),
        subtitleUrl: subtitleUrlFor(memo.itemId, record.msid),
        playSessionId: memo.psid,
      })
    : undefined;
}

function rowClient(row: WatchSessionRow): ClientInfo {
  return {
    name: row.client ?? '',
    device: row.deviceName ?? row.client ?? '',
    deviceId: row.deviceId ?? '',
    version: row.appVersion ?? '',
  };
}

/** Legacy case variants can still have multiple rows. Choose the newest
 * verified profile/device row before building any metadata or remote IDs.
 */
function uniqueDeviceRows(rows: WatchSessionRow[]): WatchSessionRow[] {
  const selected = new Map<string, WatchSessionRow>();
  for (const row of rows) {
    const profile = row.userProfile ?? row.profile;
    const client = rowClient(row);
    const id = sessionIdOf(client, profileUserId(row.uuid, profile));
    const previous = selected.get(id);
    if (
      !previous ||
      previous.lastCheckinAt < row.lastCheckinAt ||
      (previous.lastCheckinAt === row.lastCheckinAt &&
        row.sessionKey === sessionKeyFor(client, profile))
    )
      selected.set(id, row);
  }
  return [...selected.values()];
}

/** The caller's own session is the one this request is from, so it is active now. */
export async function sessionFromRow(
  ctx: JellyfinRequestContext,
  row: WatchSessionRow,
  user: Profile,
  own: { remoteIp: string | undefined } | null,
  opts: { streams?: boolean; uuid?: string } = {}
) {
  const client = own ? ctx.client : rowClient(row);
  const session = sessionInfo(
    // A linked account's session ids and user id key off its own uuid; the
    // profile's own name wins over the caller's addon name.
    opts.uuid ?? ctx.uuid,
    ctx.userData,
    user,
    client,
    own?.remoteIp
  );
  const checkIn = new Date(row.lastCheckinAt).toISOString();
  const playing =
    row.endedAt == null &&
    row.lastCheckinAt >=
      Date.now() - appConfig.watchState.sessionIdleTimeout * 1000;
  const [item, streams] = playing
    ? await Promise.all([
        summaryItem(ctx, row),
        opts.streams ? playingStreams(ctx, row) : undefined,
      ])
    : [null, undefined];
  return {
    ...session,
    LastActivityDate: own ? session.LastActivityDate : checkIn,
    LastPlaybackCheckIn: checkIn,
    ...(playing
      ? {
          PlayState: {
            ...session.PlayState,
            PositionTicks: msToTicks(row.positionMs),
            IsPaused: row.paused,
            ...(row.mediaSourceId ? { MediaSourceId: row.mediaSourceId } : {}),
            ...(row.audioStreamIndex != null
              ? { AudioStreamIndex: row.audioStreamIndex }
              : {}),
            ...(row.subtitleStreamIndex != null
              ? { SubtitleStreamIndex: row.subtitleStreamIndex }
              : {}),
          },
        }
      : {}),
    ...(item
      ? { NowPlayingItem: streams ? { ...item, MediaStreams: streams } : item }
      : {}),
  };
}

function withRemote<S extends ReturnType<typeof sessionInfo>>(
  session: S,
  device: RemoteDevice
): S {
  return {
    ...session,
    Id: sessionIdOf(device.client, device.userId),
    Capabilities: {
      ...session.Capabilities,
      PlayableMediaTypes: device.media,
      SupportedCommands: device.commands,
      SupportsMediaControl: device.mediaControl,
    },
    PlayableMediaTypes: device.media,
    SupportedCommands: device.commands,
    SupportsMediaControl: device.mediaControl,
    SupportsRemoteControl: true,
  };
}

/** One read of each history for what the devices play. */
async function deviceSessions(
  ctx: JellyfinRequestContext,
  devices: RemoteDevice[]
) {
  const found = devices.flatMap((device) => {
    const user = profileById(ctx.userData, device.profile);
    if (!user) return [];
    const scope = watchScopeOf(ctx.uuid, user);
    const key = sessionKeyFor(device.client, user.id);
    return [
      {
        device,
        user,
        scope,
        identity: {
          name: device.client.name,
          deviceId: device.client.deviceId,
          userProfile: user.id,
        },
        at: JSON.stringify([scope.profile, key]),
      },
    ];
  });
  const scopes = new Map(found.map((f) => [f.scope.profile, f.scope]));
  const rows = new Map<string, WatchSessionRow>();
  await Promise.all(
    [...scopes.values()].map(async (scope) => {
      const identities = found
        .filter((f) => f.scope.profile === scope.profile)
        .map((f) => f.identity);
      for (const row of uniqueDeviceRows(
        await WatchSessionRepository.listForDevices(scope, identities)
      )) {
        const key = sessionKeyFor(
          rowClient(row),
          row.userProfile ?? row.profile
        );
        rows.set(JSON.stringify([scope.profile, key]), row);
      }
    })
  );
  return Promise.all(
    found.map(async ({ device, user, at }) => {
      const row = rows.get(at);
      return withRemote(
        row &&
          row.endedAt == null &&
          (row.userProfile ?? row.profile) === user.id &&
          row.lastCheckinAt >=
            Date.now() - appConfig.watchState.sessionIdleTimeout * 1000
          ? await sessionFromRow(ctx, row, user, null, { streams: true })
          : sessionInfo(ctx.uuid, ctx.userData, user, device.client, undefined),
        device
      );
    })
  );
}

const sameDevice = (
  session: ReturnType<typeof sessionInfo>,
  device: RemoteDevice
) =>
  session.UserId === device.userId &&
  session.Client === device.client.name &&
  session.DeviceId.toLowerCase() === device.client.deviceId.toLowerCase();

/** The sessions on devices that take remote control, with what they take. */
export function withControls<S extends ReturnType<typeof sessionInfo>>(
  sessions: S[],
  devices: RemoteDevice[]
): S[] {
  const selected = new Map<string, S>();
  for (const s of sessions) {
    const device = devices.find((d) => sameDevice(s, d));
    const session = device ? withRemote(s, device) : s;
    const previous = selected.get(session.Id);
    if (!previous || previous.LastPlaybackCheckIn < session.LastPlaybackCheckIn)
      selected.set(session.Id, session);
  }
  return [...selected.values()];
}

async function withDevices<S extends ReturnType<typeof sessionInfo>>(
  ctx: JellyfinRequestContext,
  sessions: S[],
  devices: RemoteDevice[]
) {
  const listed = withControls(sessions, devices);
  const idle = await deviceSessions(
    ctx,
    devices.filter((d) => !sessions.some((s) => sameDevice(s, d)))
  );
  return [...listed, ...idle];
}

/** Not res.json: this route is never revalidated, so its ETag hash is wasted. */
const send = (res: Response, body: unknown) =>
  res.type('json').end(JSON.stringify(body));

/*
 * Ordinary profiles see their own devices, even with shared watch history.
 * The account owner and API keys retain access to profiles of that account;
 * inherited sources do not make another configuration's sessions visible.
 */
const sessionsHandler = (versioned: boolean) =>
  jf(async (req, res, ctx) => {
    const respond = (sessions: unknown[]) =>
      send(res, versioned ? { version: 1, sessions } : sessions);
    res.set('Cache-Control', 'private, no-store');
    const within = Number(qs(req, 'ActiveWithinSeconds'));
    const since = within > 0 ? Date.now() - within * 1000 : 0;
    const deviceId = qs(req, 'DeviceId')?.toLowerCase();
    const onDevice = (id: string | null) =>
      !deviceId || id?.toLowerCase() === deviceId;
    const devices = (await controllableDevices(ctx)).filter((d) =>
      onDevice(d.client.deviceId)
    );

    const controllableBy = qs(req, 'ControllableByUserId');
    if (controllableBy) {
      const requested = controllableBy.replace(/-/g, '').toLowerCase();
      // This parameter cannot impersonate a different controller. An account
      // owner may manage its own local profiles; a key has the same scope.
      const controller = profilesOf(ctx.userData).find(
        (p) => profileUserId(ctx.uuid, p.id) === requested
      );
      const allowed =
        controller &&
        (ctx.apiKey || isOwner(ctx.profile) || requested === ctx.userId);
      respond(
        allowed
          ? await deviceSessions(
              ctx,
              devices.filter(
                (d) => isOwner(controller) || d.userId === requested
              )
            )
          : []
      );
      return;
    }

    const ownIdentity = {
      name: ctx.client.name,
      deviceId: ctx.client.deviceId,
      userProfile: ctx.profile.id,
    };

    if (ctx.apiKey || isOwner(ctx.profile)) {
      const rows = await WatchSessionRepository.listForUuid(
        ctx.uuid,
        SESSIONS_LIMIT
      );
      const sessions = [];
      let own = false;
      for (const row of uniqueDeviceRows(rows)) {
        if (row.lastCheckinAt < since || !onDevice(row.deviceId)) continue;
        const user = profileById(ctx.userData, row.userProfile ?? row.profile);
        if (!user) continue;
        const current = !ctx.apiKey && watchDeviceMatches(row, ownIdentity);
        own ||= current;
        sessions.push(
          sessionFromRow(
            ctx,
            row,
            user,
            current ? { remoteIp: req.userIp } : null
          )
        );
      }
      if (!ctx.apiKey && !own && onDevice(ctx.client.deviceId)) {
        const row = uniqueDeviceRows(
          await WatchSessionRepository.listForDevices(ctx.watch, [ownIdentity])
        )[0];
        sessions.unshift(
          row
            ? sessionFromRow(ctx, row, ctx.profile, { remoteIp: req.userIp })
            : Promise.resolve(
                sessionInfo(
                  ctx.uuid,
                  ctx.userData,
                  ctx.profile,
                  ctx.client,
                  req.userIp
                )
              )
        );
      }
      respond(await withDevices(ctx, await Promise.all(sessions), devices));
      return;
    }

    const listedRows = await WatchSessionRepository.listForScope(
      ctx.watch,
      SESSIONS_LIMIT,
      ctx.profile.id
    );
    const rows = uniqueDeviceRows(listedRows);
    const ownRow =
      rows.find((r) => watchDeviceMatches(r, ownIdentity)) ??
      (listedRows.length === SESSIONS_LIMIT
        ? uniqueDeviceRows(
            await WatchSessionRepository.listForDevices(ctx.watch, [
              ownIdentity,
            ])
          )[0]
        : null);
    const others = rows.filter(
      (r) =>
        !watchDeviceMatches(r, ownIdentity) &&
        r.lastCheckinAt >= since &&
        onDevice(r.deviceId)
    );

    const own = onDevice(ctx.client.deviceId)
      ? ownRow
        ? sessionFromRow(ctx, ownRow, ctx.profile, { remoteIp: req.userIp })
        : sessionInfo(
            ctx.uuid,
            ctx.userData,
            ctx.profile,
            ctx.client,
            req.userIp
          )
      : null;
    const sessions = await Promise.all([
      ...(own ? [own] : []),
      ...others.map((r) => sessionFromRow(ctx, r, ctx.profile, null)),
    ]);
    respond(await withDevices(ctx, sessions, devices));
  });

// The legacy Jellyfin endpoint stays an array. An authenticated Venaryo
// client needs scoped-session proof in the actual data response, not a stale
// cached /System/Info capability that could survive a server rollback.
router.get('/Sessions', sessionsHandler(false));
router.get('/Venaryo/DeviceSessions', sessionsHandler(true));
router.post(
  ['/Sessions/Viewing', '/Sessions/Logout'],
  jfOptional(async (_req, res) => {
    res.status(204).end();
  })
);
router.all(
  '/Sessions/:sessionId/{*rest}',
  (req, _res, next) =>
    /^playing$/i.test(String(req.params.sessionId)) ? next('route') : next(),
  jf(async (_req, res) => {
    res.status(204).end();
  })
);

router.get(
  '/Devices',
  jf(async (req, res, ctx) => {
    res.json({
      Items: [
        {
          Name: ctx.client.device,
          Id: ctx.client.deviceId,
          LastUserName: profileName(ctx.userData, ctx.profile),
          AppName: ctx.client.name,
          AppVersion: ctx.client.version,
          LastUserId: ctx.userId,
          DateLastActivity: new Date().toISOString(),
          Capabilities: {
            PlayableMediaTypes: ['Video'],
            SupportedCommands: [],
            SupportsMediaControl: false,
            SupportsPersistentIdentifier: false,
          },
        },
      ],
      TotalRecordCount: 1,
      StartIndex: 0,
    });
  })
);
router.get(
  '/Devices/Info',
  jf(async (_req, res, ctx) => {
    res.json({
      Name: ctx.client.device,
      Id: ctx.client.deviceId,
      AppName: ctx.client.name,
      AppVersion: ctx.client.version,
    });
  })
);
router.get(
  '/Devices/Options',
  jf(async (_req, res) => {
    res.json({ CustomName: null });
  })
);
router.post(
  '/Devices/Options',
  jf(async (_req, res) => {
    res.status(204).end();
  })
);

export type { JellyfinRequestContext };
export { param };
export default router;
