import './app/globals.css';
import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/inter/700.css';

import React from 'react';
import ReactDOM from 'react-dom/client';
import { RouterProvider } from '@tanstack/react-router';
import { QueryClientProvider } from '@tanstack/react-query';
import { queryClient } from '@/lib/query-client';

const App = React.lazy(() =>
  import('./router').then(({ router }) => ({
    default: () => <RouterProvider router={router} />,
  }))
);

function ViewerGate() {
  const [maintenance, setMaintenance] = React.useState(false);
  React.useEffect(() => {
    const check = async () => {
      try {
        const res = await fetch('/api/v1/viewer-status', { cache: 'no-store' });
        if (res.ok) setMaintenance((await res.json()).maintenance === true);
      } catch {}
    };
    void check();
    const timer = setInterval(check, 30000);
    return () => clearInterval(timer);
  }, []);
  if (!maintenance) return <App />;
  const message = (
    <div role="status" className="p-4 text-center text-white bg-zinc-900">
      Estamos em manutenção. Tente novamente em alguns minutos.
    </div>
  );
  if (
    location.pathname === '/login' ||
    location.pathname.startsWith('/dashboard')
  )
    return (
      <>
        {message}
        <App />
      </>
    );
  return (
    <main className="min-h-screen grid place-content-center bg-black">
      {message}
      <a className="text-center p-4" href="/login">
        Administração
      </a>
    </main>
  );
}
const rootEl = document.getElementById('root')!;

ReactDOM.createRoot(rootEl).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      <React.Suspense fallback={null}>
        <ViewerGate />
      </React.Suspense>
    </QueryClientProvider>
  </React.StrictMode>
);
