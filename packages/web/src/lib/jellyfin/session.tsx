import React from 'react';
import { t } from '@lingui/core/macro';
import { toast } from 'sonner';
import { useQueryClient } from '@tanstack/react-query';
import { passwordLogin } from './password-login';
import {
  finishQuickConnect,
  quickConnectRequestOptions,
  quickConnectTarget,
} from './quick-connect';
import { currentServer } from './servers';
import { cancelAppSignIn } from './app-auth';
import { takeDiscordReturn } from './discord-return';
import { configSessionToken, hasConfigSessionCookie } from './config-session';
import {
  clearDirectMediaAccess,
  startDirectMediaAccess,
} from './direct-media-access';
import { ConnectionError, JellyfinClient, JellyfinError } from './client';
import { currentHost } from '@/lib/hosts';
import {
  clearCredentials,
  readCredentials,
  saveCredentials,
  signedOut,
} from './credentials';
import { storage } from '@/lib/storage';
import { settings, syncPreferences } from '@/lib/settings';
import {
  stopDeviceNotices,
  useDeviceSession,
} from '@/lib/hosts/shell/device-notices';
import { useLatest } from '@/hooks/use-latest';
import { forgetSavedUser, forgetUser, savedUser, saveUser } from '@/lib/cache';
import { watchServer } from './connection';
import { startOver } from '@/lib/paths';
import { startPath } from '@/lib/start-page';
import type {
  AiostreamsUser,
  AuthenticationResult,
  Branding,
  PickableUser,
  UserDto,
} from './types';

interface SessionValue {
  client: JellyfinClient;
  user: UserDto;
  /** A client acting as another user of the configuration. */
  clientFor(userId: string): Promise<JellyfinClient>;
  switchUser(): void;
  signOut(): void;
  /** Only in the standalone build. */
  changeServer?: () => void;
}

const SessionContext = React.createContext<SessionValue | null>(null);

export function useSession(): SessionValue {
  const value = React.useContext(SessionContext);
  if (!value) throw new Error('useSession must be used within a session');
  return value;
}

export type SessionPhase =
  | { kind: 'loading' }
  | { kind: 'signed-out'; discordError?: string }
  /** Temporary server failure; nothing is forgotten. */
  | { kind: 'unreachable'; busy?: true }
  /** Each user says what picking it asks for. */
  | {
      kind: 'picking';
      /** Whatever can already speak for the configuration, for its branding. */
      client: JellyfinClient;
      branding?: Branding;
      users: PickableUser[];
      choose(userId: string, secret?: string): Promise<void>;
    }
  | {
      kind: 'ready';
      client: JellyfinClient;
      user: UserDto;
      /** A cached sign-in is displayed while the server validates its token. */
      restoring?: true;
      /** The bounded server validation failed; the cached user stays usable offline. */
      restoreFailed?: true;
    };

const lastUserKey = (base: string) => `aiostreams-web-last-user:${base}`;
/**
 * The user who left for the picker here. Until then a user with a PIN stays
 * unlocked; after, they need it to come back, even once the app restarts.
 */
const leftKey = (base: string) => `aiostreams-web-left-user:${base}`;
/** Picked on the shared picker, so its launch doesn't ask again. */
const pickedKey = (base: string) => `aiostreams-web-picked-user:${base}`;
const AWAY_MS = 30 * 60_000;

export function asksWho(base: string): boolean {
  const stored = readCredentials(base);
  if (!stored || storage.get<string>(pickedKey(base)) === stored.userId)
    return false;
  return (
    storage.get<string>(leftKey(base)) === stored.userId ||
    settings.account.askWho.read()
  );
}

/** Who carries on without their PIN: the last user, unless they left for the picker. */
export function stayingUser(base: string): string | null {
  const stored = readCredentials(base);
  return stored && storage.get<string>(leftKey(base)) !== stored.userId
    ? stored.userId
    : null;
}

/** Through the session this device already has on that server; true when it switched user. */
export async function enterOn(
  base: string,
  userId: string,
  secret?: string
): Promise<boolean> {
  cancelAppSignIn();
  const stored = readCredentials(base);
  if (!stored) throw new Error('Not signed in there');
  if (stored.userId !== userId || secret) {
    const auth = await new JellyfinClient(
      base,
      stored.token
    ).post<AuthenticationResult>('/AIOStreams/Token', {
      UserId: userId,
      ...(secret ? { Pw: secret } : {}),
    });
    saveCredentials(base, {
      serverId: auth.ServerId ?? '',
      token: auth.AccessToken!,
      userId,
    });
    saveUser(base, auth.User!);
  }
  storage.set(lastUserKey(base), userId);
  storage.remove(leftKey(base));
  storage.set(pickedKey(base), userId);
  return stored.userId !== userId;
}

/** Ends the token on the server and forgets the sign-in here. */
export async function endSession(
  base: string,
  token: string | null
): Promise<void> {
  cancelAppSignIn();
  const client = new JellyfinClient(
    base,
    token ?? readCredentials(base)?.token ?? null
  );
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5_000);
  const remote = client.token
    ? Promise.all([
        clearDirectMediaAccess(client, controller.signal),
        client
          .request('POST', '/Sessions/Logout', {
            keepalive: true,
            connectivity: false,
            signal: controller.signal,
          })
          .then(
            () => true,
            () => false
          ),
      ])
    : undefined;
  forgetUser(base, readCredentials(base)?.userId);
  clearCredentials(base);
  storage.remove(lastUserKey(base));
  storage.remove(leftKey(base));
  currentHost().watchNext?.([]);
  try {
    if (remote && !(await remote).some(Boolean))
      toast.warning(
        t`Signed out on this device. Server sign-out could not be confirmed.`
      );
  } finally {
    clearTimeout(timeout);
  }
}

/** The configuration page's hand-off, which asks first when the account has a PIN. */
type WebTokenResult =
  | AuthenticationResult
  | {
      needsPin: true;
      User: UserDto;
      avatar: string | null;
      branding: Branding;
    };

/** The uuid or `/u/<alias>` a picker address names, as a sign-in takes it. */
export function pickerAccount(base: string): string {
  const parts = new URL(base).pathname.split('/').filter(Boolean);
  if (parts.length < 3) return '';
  const kind = parts[1].toLowerCase();
  // A user's own address names no account.
  if (kind === 'p') return '';
  return kind === 'u' ? decodeURIComponent(parts[2]).toLowerCase() : parts[1];
}

/**
 * Signs in the way jellyfin-web does, then lets a configuration with several
 * users pick one. With `askAll`, switching and coming back ask on the shared
 * picker instead.
 */
export function useSessionPhase(
  base: string,
  openShared: (target: string) => void,
  askAll?: () => void
) {
  const queryClient = useQueryClient();
  const [phase, setPhase] = React.useState<SessionPhase>({ kind: 'loading' });
  const quickConnectGeneration = React.useRef(0);
  React.useLayoutEffect(() => {
    quickConnectGeneration.current++;
    return () => {
      quickConnectGeneration.current++;
    };
  }, [base, phase.kind]);
  React.useEffect(() => watchServer(base), [base]);
  React.useEffect(() => {
    if (phase.kind === 'signed-out') stopDeviceNotices();
  }, [phase.kind]);
  const askShared = React.useCallback(async () => {
    await startOver(startPath());
    askAll?.();
  }, [askAll]);

  const adopt = React.useCallback(
    (
      proof: JellyfinClient,
      auth: AuthenticationResult,
      discordAlias?: string
    ) => {
      const user = auth.User!;
      cancelAppSignIn();
      saveCredentials(base, {
        serverId: auth.ServerId ?? '',
        token: auth.AccessToken!,
        userId: user.Id!,
        discordAlias,
      });
      storage.set(lastUserKey(base), user.Id);
      storage.remove(leftKey(base));
      saveUser(base, user);
      setPhase({
        kind: 'ready',
        client: proof.withToken(auth.AccessToken!),
        user,
      });
    },
    [base]
  );

  const switchTo = React.useCallback(
    async (proof: JellyfinClient, userId: string, secret?: string) => {
      const auth = await proof.post<AuthenticationResult>('/AIOStreams/Token', {
        UserId: userId,
        ...(secret ? { Pw: secret } : {}),
      });
      queryClient.removeQueries({ queryKey: ['jf'] });
      adopt(proof, auth);
    },
    [adopt, queryClient]
  );

  /**
   * `stay`, still signed in here, carries on without a PIN. Whoever is picked
   * starts on the start page, with no way back to the pages before.
   */
  const pick = React.useCallback(
    async (proof: JellyfinClient, users: PickableUser[], stay?: UserDto) => {
      // Before the session's router unmounts: mounted again, it doesn't load a place it moved to meanwhile.
      await startOver(startPath());
      setPhase({
        kind: 'picking',
        client: proof,
        users: users.map((u) =>
          stay && u.user.Id === stay.Id ? { ...u, needs: null } : u
        ),
        choose: async (id, secret) => {
          if (!stay || id !== stay.Id) return switchTo(proof, id, secret);
          setPhase({ kind: 'ready', client: proof, user: stay });
        },
      });
    },
    [switchTo]
  );

  /** Who to pick from as the app opens, or null to carry on as before. */
  const askWho = React.useCallback(
    async (proof: JellyfinClient, left: boolean) => {
      if (!left && !settings.account.askWho.read()) return null;
      const users = await proof
        .get<PickableUser[]>('/AIOStreams/Users')
        .catch(() => null);
      return users && (left || users.length > 1) ? users : null;
    },
    []
  );

  /**
   * Sign-in always carries the signed-in identity straight in: the sign-in
   * screen never shows a profile picker (profiles are reached from inside the
   * session instead).
   */
  const enter = React.useCallback(
    async (proof: JellyfinClient, signedIn: AuthenticationResult) => {
      adopt(proof, signedIn);
    },
    [adopt]
  );

  const [attempt, setAttempt] = React.useState(0);
  const retry = React.useCallback(() => {
    setPhase({ kind: 'loading' });
    setAttempt((n) => n + 1);
  }, []);

  React.useEffect(() => {
    let cancelled = false;
    const boot = new AbortController();
    const anonymous = new JellyfinClient(base);
    const run = async () => {
      // Let StrictMode discard the first effect before taking the one-shot result.
      await Promise.resolve();
      if (cancelled) return;
      const discord = takeDiscordReturn();
      if (discord && 'error' in discord) {
        setPhase({ kind: 'signed-out', discordError: discord.error });
        return;
      }
      const stored = readCredentials(base);
      const bootToken = discord?.token ?? stored?.token;
      if (bootToken) {
        const client = anonymous.withToken(bootToken);
        if (discord) {
          // The token is validated by the server call below; nothing is
          // trusted from the URL beyond the token itself.
          const [me] = await Promise.all([
            client.get<UserDto>('/Users/Me').then(
              (user) => ({ user }),
              (error: unknown) => ({ error })
            ),
          ]);
          if ('user' in me && me.user.Id && !cancelled) {
            // Use the same credential store and account boundary as password login.
            queryClient.removeQueries({ queryKey: ['jf'] });
            storage.remove(pickedKey(base));
            adopt(
              client,
              {
                User: me.user,
                AccessToken: bootToken,
                ServerId: me.user.ServerId ?? '',
              },
              discord.alias
            );
            return;
          }
          if (!cancelled) {
            setPhase({ kind: 'signed-out', discordError: 'session' });
            return;
          }
          return;
        }
        // Opens with the saved user at once; the server's answer replaces it.
        // A cached identity alone cannot consume an incoming shared title.
        const saved = savedUser(base, stored!.userId);
        storage.remove(pickedKey(base));
        if (saved && !cancelled)
          setPhase({ kind: 'ready', client, user: saved, restoring: true });
        const stillCurrent = () =>
          !cancelled &&
          (!__STANDALONE__ || currentServer() === base) &&
          readCredentials(base)?.token === bootToken &&
          readCredentials(base)?.userId === stored!.userId;
        const validate = async (): Promise<
          { user: UserDto } | { error: unknown; timedOut?: boolean }
        > => {
          const controller = new AbortController();
          const cancel = () => controller.abort();
          boot.signal.addEventListener('abort', cancel, { once: true });
          let timedOut = false;
          const timer = setTimeout(() => {
            timedOut = true;
            controller.abort();
          }, 5000);
          try {
            const user = await client.request<UserDto>('GET', '/Users/Me', {
              signal: controller.signal,
            });
            if (user.Id !== stored!.userId)
              throw new Error('Invalid saved identity');
            return { user };
          } catch (error) {
            return { error, timedOut };
          } finally {
            clearTimeout(timer);
            boot.signal.removeEventListener('abort', cancel);
          }
        };
        let me = await validate();
        // A gateway outage is not a rejection of the token. Try briefly
        // again, but leave the offline session usable if it doesn't recover.
        // Never retry a permission refusal or accept a mismatched user.
        for (const delay of [350, 1000]) {
          if (
            !stillCurrent() ||
            'user' in me ||
            !(
              me.timedOut ||
              me.error instanceof ConnectionError ||
              (me.error instanceof JellyfinError && me.error.status >= 500)
            )
          )
            break;
          await new Promise((resolve) => setTimeout(resolve, delay));
          if (!stillCurrent()) return;
          me = await validate();
        }
        if (!stillCurrent()) return;
        if ('user' in me) {
          const { user } = me;
          saveUser(base, user);
          setPhase((current) =>
            current.kind === 'ready' &&
            current.client === client &&
            !current.restoring &&
            JSON.stringify(current.user) === JSON.stringify(user)
              ? current
              : { kind: 'ready', client, user }
          );
          return;
        }
        if (!isUnauthorized(me.error)) {
          setPhase((current) =>
            current.kind === 'ready' && current.client !== client
              ? current
              : saved
                ? {
                    kind: 'ready',
                    client,
                    user: saved,
                    restoring: true,
                    restoreFailed: true,
                  }
                : { kind: 'unreachable' }
          );
          return;
        }
        clearCredentials(base);
        forgetSavedUser(base);
        await startOver(startPath());
      }
      if (!__STANDALONE__ && hasConfigSessionCookie() && !signedOut(base)) {
        let auth: WebTokenResult | null = null;
        try {
          auth = await configSessionToken<WebTokenResult>();
        } catch (error) {
          if (error instanceof JellyfinError && error.status === 503) {
            if (!cancelled) setPhase({ kind: 'unreachable', busy: true });
            return;
          }
        }
        if (auth && 'needsPin' in auth) {
          if (!cancelled)
            setPhase({
              kind: 'picking',
              client: anonymous,
              branding: auth.branding,
              users: [
                {
                  user: auth.User,
                  avatar: auth.avatar,
                  needs: 'pin',
                },
              ],
              choose: async (_id, pin) => {
                const signedIn = await configSessionToken<AuthenticationResult>(
                  { pin: pin ?? '' }
                );
                await enter(
                  anonymous.withToken(signedIn.AccessToken!),
                  signedIn
                );
              },
            });
          return;
        }
        if (auth?.AccessToken) {
          if (!cancelled)
            await enter(anonymous.withToken(auth.AccessToken), auth);
          return;
        }
      }
      if (!cancelled) setPhase({ kind: 'signed-out' });
    };
    run().catch(() => {
      if (!cancelled) setPhase({ kind: 'signed-out' });
    });
    return () => {
      cancelled = true;
      boot.abort();
    };
  }, [base, enter, pick, askWho, attempt, adopt, queryClient]);

  const signIn = React.useCallback(
    async (username: string, password: string, linkedSignIn: boolean) => {
      cancelAppSignIn();
      const { target, auth } = await passwordLogin(
        base,
        linkedSignIn,
        username,
        (address, name) =>
          new JellyfinClient(address).post<AuthenticationResult>(
            '/Users/AuthenticateByName',
            { Username: name, Pw: password }
          ),
        (error) =>
          error instanceof JellyfinError &&
          error.status === 401 &&
          error.message === 'Invalid username or password'
      );
      if (target !== base) {
        // Remount the whole session on the API that issued the token.
        saveCredentials(target, {
          serverId: auth.ServerId ?? '',
          token: auth.AccessToken!,
          userId: auth.User!.Id!,
          entryBase: base,
        });
        queryClient.removeQueries({ queryKey: ['jf'] });
        openShared(target);
        return;
      }
      const proof = new JellyfinClient(base, auth.AccessToken ?? null);
      // A name that carries or is a user signs in as that user.
      const named =
        username.toLowerCase() === (auth.User?.Name ?? '').toLowerCase();
      if (username.includes('/') || named) adopt(proof, auth);
      else await enter(proof, auth);
    },
    [adopt, base, enter, openShared, queryClient]
  );

  /** Signs in as the user the approving app chose. */
  const signInWithQuickConnect = React.useCallback(
    async (secret: string, target: string, signal: AbortSignal) => {
      if (target !== base && target !== quickConnectTarget(base, true)) return;
      cancelAppSignIn();
      const generation = quickConnectGeneration.current;
      await finishQuickConnect(
        target,
        secret,
        (address, code) =>
          new JellyfinClient(address).request<AuthenticationResult>(
            'POST',
            '/Users/AuthenticateWithQuickConnect',
            {
              body: { Secret: code },
              // A late completion belongs to the old screen, not global connectivity.
              connectivity: false,
              ...quickConnectRequestOptions(base, address),
            }
          ),
        () =>
          !signal.aborted &&
          generation === quickConnectGeneration.current &&
          (!__STANDALONE__ || currentServer() === base),
        (target, auth) => {
          if (target !== base) {
            // The approving user may own a different configuration. Use only the
            // API that minted the token; never copy it into the source picker.
            saveCredentials(target, {
              serverId: auth.ServerId ?? '',
              token: auth.AccessToken!,
              userId: auth.User!.Id!,
              entryBase: base,
            });
            queryClient.removeQueries({ queryKey: ['jf'] });
            openShared(target);
            return;
          }
          adopt(new JellyfinClient(target, auth.AccessToken ?? null), auth);
        },
        async (target, auth) => {
          const token = auth.AccessToken;
          if (!token || readCredentials(target)?.token === token) return;
          // Never call endSession here: it clears stored credentials and could
          // sign out a later successful login. End only the abandoned token.
          const cleanup = new AbortController();
          const timeout = setTimeout(() => cleanup.abort(), 5_000);
          try {
            // The standard Logout also leaves SyncPlay for the device. Use
            // self-session revocation; unsupported servers fail harmlessly.
            await new JellyfinClient(target, token).request(
              'POST',
              '/QuickConnect/Abandon',
              {
                keepalive: true,
                connectivity: false,
                signal: cleanup.signal,
                redirect: 'error',
              }
            );
          } finally {
            clearTimeout(timeout);
          }
        }
      );
    },
    [adopt, base, openShared, queryClient]
  );

  const switchUser = React.useCallback(async () => {
    if (phase.kind !== 'ready') return;
    cancelAppSignIn();
    const proof = phase.client;
    const users = askAll
      ? null
      : await proof.get<PickableUser[]>('/AIOStreams/Users');
    storage.set(leftKey(base), phase.user.Id);
    await (users ? pick(proof, users) : askShared());
  }, [base, phase, pick, askAll, askShared]);

  // Back after a while away counts as opening the app.
  const latest = useLatest({ phase, pick, askWho, askAll, askShared });
  React.useEffect(() => {
    let hiddenAt = 0;
    const onVisibility = () => {
      if (document.hidden) return void (hiddenAt = Date.now());
      const away = hiddenAt > 0 && Date.now() - hiddenAt >= AWAY_MS;
      hiddenAt = 0;
      const { phase, pick, askWho, askAll, askShared } = latest.current;
      if (
        !away ||
        phase.kind !== 'ready' ||
        location.hash.startsWith('#/play/')
      )
        return;
      if (askAll) {
        if (settings.account.askWho.read()) void askShared();
        return;
      }
      void askWho(phase.client, false).then(
        (users) => users && pick(phase.client, users, phase.user)
      );
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [latest]);

  const signOut = React.useCallback(async () => {
    cancelAppSignIn();
    stopDeviceNotices();
    await startOver(startPath());
    await endSession(base, phase.kind === 'ready' ? phase.client.token : null);
    queryClient.removeQueries({ queryKey: ['jf'] });
    setPhase({ kind: 'signed-out' });
  }, [base, phase, queryClient]);

  // A token the server stops taking ends the session, rather than failing every page.
  React.useEffect(() => {
    if (phase.kind !== 'ready') return;
    return queryClient.getQueryCache().subscribe((event) => {
      if (
        event.type === 'updated' &&
        event.action.type === 'error' &&
        isUnauthorized(event.action.error)
      )
        signOut();
    });
  }, [phase.kind, queryClient, signOut]);

  return {
    base,
    phase,
    signIn,
    signInWithQuickConnect,
    switchUser,
    signOut,
    retry,
  };
}

export function SessionProvider({
  client,
  user,
  switchUser,
  signOut,
  changeServer,
  children,
}: {
  client: JellyfinClient;
  user: UserDto;
  switchUser: () => void;
  signOut: () => void;
  changeServer?: () => void;
  children: React.ReactNode;
}) {
  useDeviceSession(client, user.Id!);
  const others = React.useRef(new Map<string, Promise<JellyfinClient>>());
  React.useEffect(() => others.current.clear(), [client]);
  React.useEffect(() => startDirectMediaAccess(client), [client]);
  const everyoneId = (user as AiostreamsUser).aiostreams?.everyone;
  React.useEffect(
    () => syncPreferences(client, user.Id!, everyoneId),
    [client, user.Id, everyoneId]
  );

  const clientFor = React.useCallback(
    (userId: string) => {
      if (userId === user.Id) return Promise.resolve(client);
      let pending = others.current.get(userId);
      if (!pending) {
        pending = client
          .post<AuthenticationResult>('/AIOStreams/Token', { UserId: userId })
          .then((auth) => client.withToken(auth.AccessToken!));
        pending.catch(() => others.current.delete(userId));
        others.current.set(userId, pending);
      }
      return pending;
    },
    [client, user.Id]
  );

  const value = React.useMemo(
    () => ({ client, user, clientFor, switchUser, signOut, changeServer }),
    [client, user, clientFor, switchUser, signOut, changeServer]
  );
  return (
    <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
  );
}

export function isUnauthorized(error: unknown): boolean {
  return error instanceof JellyfinError && error.status === 401;
}
