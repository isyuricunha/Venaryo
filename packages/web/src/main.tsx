import './lib/jellyfin/discord-return';
import './styles.css';
import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/inter/700.css';

import React from 'react';
import ReactDOM from 'react-dom/client';
import { i18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query';
import JellyfinWebApp from './app';
import { persister } from './lib/cache';
import { followReachable } from './lib/jellyfin/connection';
import { startI18n } from './lib/i18n';
import { setupTv } from './lib/tv';
import { tvPolicy } from './lib/android-tv';

onlineManager.setEventListener(followReachable);
setupTv();

const policy = tvPolicy();
const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      ...(policy ? { gcTime: policy.queryGcMs } : {}),
      retry: false,
      persister,
      // Runs even while the server is out of reach, so saved copies still load.
      networkMode: 'offlineFirst',
    },
  },
});

// Only evict inactive, idle entries. Never remove a query mid-request or from
// the focused page; normal expiry still applies to every cached query.
if (policy) {
  const cache = queryClient.getQueryCache();
  const limit = policy.inactiveQueries;
  let pending = false;
  cache.subscribe((event) => {
    if (
      pending ||
      (event.type !== 'observerRemoved' && event.type !== 'updated')
    )
      return;
    pending = true;
    setTimeout(() => {
      pending = false;
      const idle = cache
        .getAll()
        .filter(
          (query) =>
            !query.getObserversCount() &&
            query.state.fetchStatus === 'idle' &&
            query.state.status !== 'pending'
        )
        .sort((a, b) => a.state.dataUpdatedAt - b.state.dataUpdatedAt);
      for (const query of idle.slice(0, Math.max(0, idle.length - limit))) {
        if (!query.getObserversCount() && query.state.fetchStatus === 'idle')
          cache.remove(query);
      }
    }, 0);
  });
}

const container = document.getElementById('root')!;
// React listens at its root and at the body, where portals go, for every event
// it knows, so the browser would build and send one as each CSS transition and
// animation starts, which nothing uses. Their ends are used.
const UNUSED = /^(transition(run|start|cancel)|animation(start|iteration))$/;
for (const el of [container, document.body]) {
  const listen = el.addEventListener;
  el.addEventListener = function (
    this: HTMLElement,
    ...args: Parameters<HTMLElement['addEventListener']>
  ) {
    if (!UNUSED.test(args[0])) listen.apply(this, args);
  };
}

// The page waits for its language, so it never shows English first.
void startI18n().then(() =>
  ReactDOM.createRoot(container).render(
    <React.StrictMode>
      <I18nProvider i18n={i18n}>
        <QueryClientProvider client={queryClient}>
          <JellyfinWebApp />
        </QueryClientProvider>
      </I18nProvider>
    </React.StrictMode>
  )
);
