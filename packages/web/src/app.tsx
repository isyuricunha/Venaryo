import { MediaTitleContext, type MediaTitle } from './lib/media-title';
import { readCredentials as accessCredentials } from './lib/jellyfin/credentials';
import React from 'react';
import { AnimatePresence, MotionConfig, motion } from 'motion/react';
import { RouterProvider } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import { t } from '@lingui/core/macro';
import { useLingui } from '@lingui/react';
import { ThemeProvider } from 'next-themes';
import { Toaster } from '@aiostreams/ui/toaster';
import { DirectionProvider } from '@aiostreams/ui/core/direction';
import { LoadingOverlay } from '@aiostreams/ui/loading-spinner';
import {
  enterOn,
  pickerAccount,
  SessionProvider,
  useSessionPhase,
} from './lib/jellyfin/session';
import { pickerServers, usePickerProfiles } from './lib/profiles';
import { webRouter } from './router';
import { SignInScreen, Unreachable, UserPicker } from './app/sign-in/page';
import { PageBackground } from './components/shell/layout';
import { apiBase, JellyfinClient } from './lib/jellyfin/client';
import { navigate, to } from './lib/paths';
import {
  sharedAppTitleMatches,
  sharedTitleTarget,
  type SharedAppTitle,
} from './lib/public-title';
import {
  NO_SERVER_INFO,
  ServerInfoProvider,
  useServerInfoQuery,
} from './lib/jellyfin/server-info';
import {
  currentServer,
  enterServer,
  leaveServer,
  sameServer,
  savedServers,
  serverAddress,
  type SavedServer,
} from './lib/jellyfin/servers';
import { holdRemote, sendRemote } from './lib/remote/commands';
import { ServersPage } from './app/servers/page';
import { currentHost } from './lib/hosts';
import { isAndroidTvEdition } from './lib/android-tv';
import { isRtl, useVenaryoTitle } from './lib/i18n';
import { ShellSetup, shellHost, useShellLinks } from './lib/hosts/shell';
import { stopDeviceNotices } from './lib/hosts/shell/device-notices';
import { parseAppLink } from './lib/app-links';
import { saveCredentials } from './lib/jellyfin/credentials';
import {
  appServerOrigin,
  cancelAppSignIn,
  clearAppVerifier,
  takeAppVerifier,
} from './lib/jellyfin/app-auth';
import { playInPlace } from './lib/playback/session';
import { party } from './lib/party/party';
import { toast } from 'sonner';
import {
  ConfirmationDialog,
  useConfirmationDialog,
} from '@aiostreams/ui/shared/confirmation-dialog';
import { ServerStyles, ThemeStyles } from './components/shell/theme-styles';
import { WindowControls } from './components/shell/window-controls';
import { InputSetup } from './components/shell/input-setup';
import { CrashReportDialog } from './components/shell/crash-report';
import { SplashEnd } from './lib/splash';

/** The web app served at the Jellyfin API's `/web`. */
export default function JellyfinWebApp() {
  React.useEffect(() => {
    const html = document.documentElement;
    document.body.classList.add('jellyfin-web');
    html.dataset.host = currentHost().name;
    return () => {
      document.body.classList.remove('jellyfin-web');
      delete html.dataset.host;
    };
  }, []);
  useStableScrollbar();
  useNoFileDrops();
  const { i18n } = useLingui();
  const rtl = isRtl(i18n.locale);
  return (
    <DirectionProvider dir={rtl ? 'rtl' : 'ltr'}>
      <ThemeProvider attribute="class" defaultTheme="dark" forcedTheme="dark">
        <MotionConfig reducedMotion={isAndroidTvEdition() ? 'always' : 'user'}>
          <Toaster
            // It reads its props once.
            key={rtl ? 'rtl' : 'ltr'}
            dir={rtl ? 'rtl' : 'ltr'}
            swipeDirections={['top', rtl ? 'left' : 'right']}
            containerAriaLabel={t`Notifications`}
            offset={{ top: 'calc(24px + env(safe-area-inset-top))' }}
            mobileOffset={{ top: 'calc(16px + env(safe-area-inset-top))' }}
          />
          <PageBackground router={webRouter} />
          <ThemeStyles />
          <InputSetup router={webRouter} />
          {shellHost() && <ShellSetup />}
          {currentHost().name === 'desktop' && <WindowControls />}
          {__STANDALONE__ ? <Standalone /> : <Served />}
        </MotionConfig>
      </ThemeProvider>
    </DirectionProvider>
  );
}

/**
 * Keeps the page's own scrollbar on every screen, since an embedded engine can
 * drop the gutter an overlay's scroll lock reserves, and a see-through page
 * shows the empty gutter as a strip of the video surface.
 */
function useStableScrollbar() {
  React.useEffect(() => {
    const html = document.documentElement;
    html.style.overflowY = 'scroll';
    return () => {
      html.style.overflowY = '';
    };
  }, []);
}

/** A file dropped where nothing takes it would replace the page. */
function useNoFileDrops() {
  React.useEffect(() => {
    const stop = (e: DragEvent) => {
      if (e.dataTransfer?.types.includes('Files')) e.preventDefault();
    };
    window.addEventListener('dragover', stop);
    window.addEventListener('drop', stop);
    return () => {
      window.removeEventListener('dragover', stop);
      window.removeEventListener('drop', stop);
    };
  }, []);
}

function Served() {
  const [base, setBase] = React.useState(apiBase);
  return <Session key={base} base={base} openShared={setBase} />;
}

/** Picks a server first; changing server comes back here without a reload. */
function Standalone() {
  const queryClient = useQueryClient();
  const [base, setBase] = React.useState(currentServer);
  const [sessionVersion, advanceSession] = React.useReducer(
    (n: number) => n + 1,
    0
  );
  // Who's watching, asked across the saved servers.
  // The sign-in screen never shows a profile picker; picking happens from
  // inside a session only.
  const [picking, setPicking] = React.useState(false);
  // A linked server fills in the add form; it never connects on its own.
  const [linked, setLinked] = React.useState<string | null>(null);
  const [asking, setAsking] = React.useState<string | null>(null);
  const [appTitle, setAppTitle] = React.useState<SharedAppTitle | null>(null);
  // The exiting AddServer form remains mounted during its animation. Revoke
  // its authority to enter a server synchronously, before changing screens.
  const [addController, setAddController] = React.useState(
    () => new AbortController()
  );
  const addRequests = React.useRef(addController);
  const cancelAdds = React.useCallback(() => {
    addRequests.current.abort();
    addRequests.current = new AbortController();
    setAddController(addRequests.current);
  }, []);
  const [requestedTitle, setRequestedTitle] =
    React.useState<SharedAppTitle | null>(null);
  const openedAppTitle = React.useCallback((title: SharedAppTitle) => {
    setAppTitle((current) => (current === title ? null : current));
  }, []);

  const choose = React.useCallback(
    (server: SavedServer) => {
      cancelAdds();
      cancelAppSignIn();
      enterServer(server);
      setAppTitle((title) =>
        title && sharedAppTitleMatches(title, server.base) ? title : null
      );
      setLinked(null);
      setPicking(false);
      setBase(server.base);
    },
    [cancelAdds]
  );
  const disconnect = React.useCallback(() => {
    cancelAdds();
    cancelAppSignIn();
    stopDeviceNotices();
    leaveServer();
    navigate(to.home, { replace: true });
    queryClient.clear();
    setPicking(false);
    setBase(null);
  }, [cancelAdds, queryClient]);
  const leave = React.useCallback(() => {
    setAppTitle(null);
    disconnect();
  }, [disconnect]);
  const openServer = React.useCallback(
    (server: SavedServer) => {
      if (server.base === base) {
        cancelAppSignIn();
        return setPicking(false);
      }
      disconnect();
      choose(server);
    },
    [base, choose, disconnect]
  );
  const askAll = React.useCallback(() => {
    cancelAppSignIn();
    setPicking(true);
  }, []);

  const from = base ? serverAddress(base) : '';
  const adding = asking ? serverAddress(asking) : '';
  const confirmLeave = useConfirmationDialog({
    title: t`Add a server`,
    description: !asking
      ? undefined
      : base
        ? t`Leave ${from} to add ${adding}?`
        : t`Leave this server to add ${adding}?`,
    actionText: t`Continue`,
    onConfirm: () => {
      setLinked(asking);
      leave();
    },
  });
  const openConfirm = confirmLeave.open;
  const [switching, setSwitching] = React.useState<SavedServer | null>(null);
  const target = switching ? serverAddress(switching.base) : '';
  const confirmSwitch = useConfirmationDialog({
    title: t`Switch server`,
    description: switching
      ? t`Leave ${from} to open this on ${target}?`
      : undefined,
    actionText: t`Continue`,
    onConfirm: () => {
      if (!switching) return;
      leave();
      choose(switching);
    },
  });
  const openSwitch = confirmSwitch.open;
  const targetOrigin = requestedTitle?.origin ?? '';
  const confirmSharedTitle = useConfirmationDialog({
    title: t`Open a shared title`,
    description: requestedTitle
      ? t`Continue to ${targetOrigin} to open this title?`
      : undefined,
    actionText: t`Continue`,
    onConfirm: () => {
      if (!requestedTitle) return;
      // Do not choose between profiles. A single saved connection is fine
      // after confirmation; otherwise let the user choose or add one.
      const matching = savedServers().filter((server) =>
        sharedAppTitleMatches(requestedTitle, server.base)
      );
      disconnect();
      setAppTitle(requestedTitle);
      if (matching.length === 1) {
        choose(matching[0]);
      } else {
        setLinked(matching.length ? null : requestedTitle.origin + '/jellyfin');
      }
    },
  });
  useShellLinks((raw) => {
    const link = parseAppLink(raw);
    if (!link) return void toast.error(t`The app cannot open that link`);
    if (link.kind === 'shared-title') {
      if (currentHost().tv || isAndroidTvEdition()) return;
      cancelAdds();
      confirmLeave.close();
      confirmSwitch.close();
      const { title } = link;
      if (base && sharedAppTitleMatches(title, base)) {
        confirmSharedTitle.close();
        setAppTitle(title);
      } else {
        setAppTitle(null);
        setRequestedTitle(title);
        confirmSharedTitle.open();
      }
      return;
    }
    confirmSharedTitle.close();
    if (link.kind === 'auth') {
      // The browser finished a Discord sign-in; the code redeems once, here.
      void (async () => {
        const verifier = takeAppVerifier(link.server);
        if (
          !verifier ||
          !base ||
          picking ||
          appServerOrigin(base) !== appServerOrigin(link.server) ||
          accessCredentials(base)
        ) {
          return void toast.error(t`The sign-in link has expired. Try again.`);
        }
        try {
          const response = await fetch(
            `${link.server.replace(/\/+$/, '')}/api/v1/auth/app/exchange`,
            {
              method: 'POST',
              credentials: 'omit',
              redirect: 'error',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ code: link.code, verifier }),
            }
          );
          if (!response.ok) throw new Error(String(response.status));
          const result = (await response.json()) as {
            server?: string;
            base?: string;
            serverId: string;
            token: string;
            userId: string;
            name?: string;
            alias?: string;
          };
          // The base the token was issued for, so the credentials are found again.
          const target = result.base || result.server || link.server;
          if (
            appServerOrigin(target) !== appServerOrigin(link.server) ||
            typeof result.token !== 'string' ||
            !result.token ||
            typeof result.userId !== 'string' ||
            !result.userId ||
            typeof result.serverId !== 'string' ||
            !result.serverId
          )
            throw new Error('Invalid app sign-in result');
          if (
            accessCredentials(base) ||
            !clearAppVerifier(link.server, verifier)
          )
            return;
          // The sign-in names the server the token belongs to, so enter that one
          // rather than offering to add it.
          const server = {
            base: target,
            name: result.name ?? '',
            logo: null,
            lastUsed: Date.now(),
          };
          saveCredentials(target, {
            serverId: result.serverId,
            token: result.token,
            userId: result.userId,
            discordAlias: result.alias ?? link.alias,
          });
          // Same API mount as the login screen? React would otherwise keep its
          // signed-out Session instance even though its saved login changed.
          queryClient.clear();
          advanceSession();
          return choose(server);
        } catch {
          if (takeAppVerifier(link.server) === verifier)
            toast.error(t`Signing in from the browser did not finish`);
        }
      })();
      return;
    }
    setAppTitle(null);
    if (link.kind === 'route') return navigate(link.path);
    if (link.kind === 'open') return playInPlace(link.path);
    if (link.kind === 'party') return party.hold(link.invite);
    if (link.kind === 'remote') {
      const { command, server } = link;
      if (!server || (base && sameServer(server, base)))
        return sendRemote(command);
      holdRemote(command, server);
      const saved = savedServers().find((s) => sameServer(s.base, server));
      if (saved && !base) return choose(saved);
      if (saved) {
        setSwitching(saved);
        return openSwitch();
      }
      if (!base) return setLinked(server);
      setAsking(server);
      return openConfirm();
    }
    if (!base) return setLinked(link.address);
    setAsking(link.address);
    openConfirm();
  });

  return (
    <>
      <AnimatePresence mode="wait">
        <motion.div
          key={picking && base ? 'picker' : (base ?? 'servers')}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18 }}
        >
          {picking && base ? (
            <ServerInfoProvider value={NO_SERVER_INFO}>
              <SharedPicker base={base} onOpen={openServer} onManage={leave} />
            </ServerInfoProvider>
          ) : base ? (
            <Session
              key={sessionVersion}
              base={base}
              openShared={(target) =>
                choose({
                  ...savedServers().find((server) => server.base === base)!,
                  base: target,
                })
              }
              changeServer={leave}
              appTitle={
                appTitle && sharedAppTitleMatches(appTitle, base)
                  ? appTitle
                  : null
              }
              onAppTitleOpened={openedAppTitle}
              askAll={pickerServers(base).length > 0 ? askAll : undefined}
            />
          ) : (
            <ServerInfoProvider value={NO_SERVER_INFO}>
              <ServersPage
                key={linked}
                onChoose={choose}
                address={linked}
                addSignal={addController.signal}
                sharedTitle={linked ? appTitle : null}
                onCancelAddress={appTitle ? () => setAppTitle(null) : undefined}
              />
              <SplashEnd />
            </ServerInfoProvider>
          )}
        </motion.div>
      </AnimatePresence>
      <ConfirmationDialog {...confirmLeave} />
      <ConfirmationDialog {...confirmSwitch} />
      <ConfirmationDialog {...confirmSharedTitle} />
    </>
  );
}

function SharedPicker({
  base,
  onOpen,
  onManage,
}: {
  base: string;
  onOpen: (server: SavedServer) => void;
  onManage: () => void;
}) {
  const queryClient = useQueryClient();
  const profiles = usePickerProfiles(base);
  if (!profiles.some((p) => p.server.base === base)) return <LoadingOverlay />;
  return (
    <>
      <UserPicker
        users={profiles.flatMap((p) => (p.state === 'ready' ? p.users : []))}
        servers={profiles.flatMap((p) => (p.state === 'ready' ? [] : [p]))}
        onPick={async ({ user, server }, secret) => {
          if (await enterOn(server!.base, user.Id!, secret))
            queryClient.removeQueries({ queryKey: ['jf'] });
          onOpen(server!);
        }}
        onOpenServer={onOpen}
        links={[{ label: t`Manage servers`, onClick: onManage }]}
      />
      <SplashEnd />
    </>
  );
}

function Session({
  base,
  openShared,
  changeServer: leave,
  askAll,
  appTitle,
  onAppTitleOpened,
}: {
  base: string;
  openShared: (target: string) => void;
  changeServer?: () => void;
  askAll?: () => void;
  appTitle?: SharedAppTitle | null;
  onAppTitleOpened?: (title: SharedAppTitle) => void;
}) {
  const { phase, signIn, signInWithQuickConnect, switchUser, signOut, retry } =
    useSessionPhase(base, openShared, askAll);
  const changeServer = leave ?? currentHost().selectServer;

  React.useEffect(() => currentHost().start?.({ base }), [base]);

  const ready = phase.kind === 'ready' ? phase : null;
  const accessToken = ready?.client.token ?? accessCredentials(base)?.token;
  const [restriction, setRestriction] = React.useState<string | null>(null);
  React.useEffect(() => {
    let active = true;
    const check = async () => {
      try {
        const r = await fetch(base + '/Venaryo/Access', {
          headers: accessToken ? { 'X-Emby-Token': accessToken } : {},
          cache: 'no-store',
          redirect: 'error',
        });
        if (!r.ok) return;
        const { reason } = await r.json();
        if (active)
          setRestriction(
            ['blocked', 'maintenance', 'role', 'reauth', 'session'].includes(
              reason
            )
              ? reason
              : null
          );
      } catch {}
    };
    void check();
    const timer = setInterval(check, 20000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [base, accessToken]);
  // Keep the public title through a sign-in or profile/PIN picker that resets
  // the hash. Consume it only after the normal authenticated session is ready.
  const [sharedTitle, setSharedTitle] = React.useState(() =>
    __STANDALONE__ ? undefined : sharedTitleTarget(window.location.search)
  );
  React.useEffect(() => {
    if (!ready || !sharedTitle) return;
    const url = new URL(window.location.href);
    url.searchParams.delete('venaryoTitle');
    window.history.replaceState(window.history.state, '', url.href);
    webRouter.history.replace(to.item(sharedTitle));
    webRouter.history.flush();
    setSharedTitle(undefined);
  }, [ready, sharedTitle]);
  // Built anew in another language, as some text is written outside React.
  const { i18n } = useLingui();
  const anonymous = React.useMemo(() => new JellyfinClient(base), [base]);
  // The server advertises features (like Discord sign-in) only on the base
  // mount; a signed-in mount hides its config, so ask both and merge. The
  // base mount is the app mount with any /u/<alias> or /p/<uuid> removed.
  const baseMount = React.useMemo(() => {
    try {
      const url = new URL(base);
      const parts = url.pathname.split('/').filter(Boolean);
      if (parts.length >= 3 && (parts[1] === 'u' || parts[1] === 'p')) {
        url.pathname = '/' + parts[0];
        return url.origin + url.pathname;
      }
    } catch {
      /* fall through to base */
    }
    return base;
  }, [base]);
  const baseInfoQuery = useServerInfoQuery(
    React.useMemo(() => new JellyfinClient(baseMount), [baseMount])
  );
  const sessionInfoQuery = useServerInfoQuery(
    phase.kind === 'ready' || phase.kind === 'picking'
      ? phase.client
      : anonymous
  );
  const branding = phase.kind === 'picking' ? phase.branding : undefined;
  const info = React.useMemo(
    () => ({
      ...(sessionInfoQuery.data ?? baseInfoQuery.data ?? NO_SERVER_INFO),
      features: {
        ...(baseInfoQuery.data?.features ?? {}),
        ...(sessionInfoQuery.data?.features ?? {}),
      },
      ...branding,
    }),
    [sessionInfoQuery.data, baseInfoQuery.data, branding]
  );
  const defaultTitle = useVenaryoTitle();
  const [mediaTitle, setMediaTitle] = React.useState<MediaTitle>();
  const title = [mediaTitle?.text, info.name || defaultTitle]
    .filter(Boolean)
    .join(' — ');
  React.useEffect(() => {
    document.title = title;
  }, [title]);
  React.useEffect(() => {
    if (ready) currentHost().signedIn?.(ready.client);
  }, [ready]);

  const waiting =
    phase.kind === 'loading' ||
    (phase.kind === 'signed-out' && sessionInfoQuery.isLoading);
  let screen: React.ReactNode;
  switch (phase.kind) {
    case 'loading':
      screen = <LoadingOverlay />;
      break;
    case 'unreachable':
      screen = (
        <Unreachable
          address={serverAddress(base)}
          busy={phase.busy}
          onRetry={retry}
          onChangeServer={changeServer}
        />
      );
      break;
    case 'signed-out':
      // The form asks for what this server takes, so it waits to know.
      screen = sessionInfoQuery.isLoading ? (
        <LoadingOverlay />
      ) : sessionInfoQuery.isError ? (
        <Unreachable
          address={serverAddress(base)}
          onRetry={() => void sessionInfoQuery.refetch()}
          onChangeServer={changeServer}
        />
      ) : (
        <SignInScreen
          discordError={phase.discordError}
          client={anonymous}
          defaultUsername={
            info.features.configSignIn && !info.pinSignIn
              ? pickerAccount(base)
              : ''
          }
          onSignIn={(name, password) =>
            signIn(name, password, !!info.features.linkedSignIn)
          }
          onQuickConnect={signInWithQuickConnect}
          onChangeServer={changeServer}
        />
      );
      break;
    case 'picking':
      screen = (
        <UserPicker
          users={phase.users}
          onPick={(user, secret) => phase.choose(user.user.Id!, secret)}
          onChangeServer={changeServer}
        />
      );
      break;
    case 'ready':
      if (appTitle && phase.restoreFailed && !restriction) {
        // Cached/offline content is still available, but a new externally
        // supplied title must wait for an authenticated server response.
        screen = (
          <Unreachable
            address={serverAddress(base)}
            onRetry={retry}
            onChangeServer={changeServer}
            verifySession
            onBack={() => onAppTitleOpened?.(appTitle)}
          />
        );
        break;
      }
      if (sharedTitle) {
        screen = <LoadingOverlay />;
        break;
      }
      screen = (
        <SessionProvider
          client={phase.client}
          user={phase.user}
          switchUser={switchUser}
          signOut={signOut}
          changeServer={changeServer}
        >
          <MediaTitleContext.Provider value={setMediaTitle}>
            <RouterProvider router={webRouter} />
          </MediaTitleContext.Provider>
          <OpenSharedAppTitle
            title={ready?.restoring || restriction ? null : appTitle}
            opened={onAppTitleOpened}
          />
          {/* Inside a session, which its report is sent through. */}
          {shellHost() && <CrashReportDialog />}
        </SessionProvider>
      );
      break;
  }

  if (restriction) {
    const blocked = restriction === 'blocked';
    const msg = (
      <div role="alert" className="bg-zinc-900 p-5 text-center text-white">
        {restriction === 'role'
          ? t`Discord access is suspended. Check your server membership and required role.`
          : restriction === 'session'
            ? t`This device has been signed out. Sign in again to continue.`
            : restriction === 'reauth'
              ? t`Sign out and sign in with Discord again to verify your membership.`
              : blocked
                ? t`Your access is blocked. Contact the administrator.`
                : t`Maintenance in progress. Try again later.`}
      </div>
    );
    if (ready || accessToken)
      screen = (
        <main className="grid min-h-screen place-content-center bg-black text-white">
          {msg}
          <button
            className="p-4"
            onClick={() => void signOut()}
          >{t`Sign out`}</button>
        </main>
      );
    else
      screen = (
        <>
          {screen}
          <div className="fixed inset-x-0 top-0 z-50">{msg}</div>
        </>
      );
  }
  return (
    <ServerInfoProvider value={info}>
      <ServerStyles />
      <AnimatePresence mode="wait">
        <motion.div
          key={`${ready ? `ready-${ready.user.Id}` : phase.kind}-${i18n.locale}`}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18 }}
        >
          {screen}
          {!waiting && <SplashEnd />}
        </motion.div>
      </AnimatePresence>
    </ServerInfoProvider>
  );
}

/** Dispatch after the authenticated router mounts, including after a server
 * switch whose previous screen is still animating out. */
function OpenSharedAppTitle({
  title,
  opened,
}: {
  title?: SharedAppTitle | null;
  opened?: (title: SharedAppTitle) => void;
}) {
  const handled = React.useRef<SharedAppTitle | null>(null);
  React.useEffect(() => {
    if (!title || handled.current === title) return;
    handled.current = title;
    void webRouter.navigate({ href: to.item(title.itemId) }).catch(() => {
      toast.error(t`The app cannot open that link`);
    });
    opened?.(title);
  }, [opened, title]);
  return null;
}
