'use client';

import Link from 'next/link';
import { FaArrowRight, FaDownload } from 'react-icons/fa6';
import { downloadLabel, type DownloadOption } from '@/lib/downloads';
import { PLATFORM_ICONS, usePlatform } from '@/lib/platform';
import { cn } from '@/lib/cn';

const linkClass =
  'inline-flex min-h-8 items-center gap-1.5 text-sm font-medium underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4';

/** Shared getting-started links, using the same release catalog as /download. */
export function StartWatching({ options }: { options: DownloadOption[] }) {
  const { detected } = usePlatform();
  const mine = options.find((option) => option.platform === detected?.platform);
  const file = detected?.file != null ? mine?.files[detected.file] : undefined;

  return (
    <section className="border-t border-fd-border">
      <div className="mx-auto grid w-full max-w-6xl items-center gap-10 px-4 py-14 sm:px-6 lg:grid-cols-[1fr_1.1fr]">
        <div>
          <h2 className="mb-6 text-3xl font-semibold tracking-tight">
            Start watching
          </h2>
          <ol className="space-y-5">
            <li>
              <h3 className="font-semibold">1. Get your server address</h3>
              <p className="my-2 text-sm text-fd-muted-foreground">
                Use a Venaryo server you trust, with the connection address and
                account supplied by its operator.
              </p>
              <Link href="/getting-started" className={linkClass}>
                Connection guide{' '}
                <FaArrowRight aria-hidden="true" className="size-3" />
              </Link>
            </li>
            <li>
              <h3 className="font-semibold">2. Choose your app</h3>
              <p className="my-2 text-sm text-fd-muted-foreground">
                Pick the native package for your computer, phone or TV, or use
                the web player for your server.
              </p>
              {file?.href && mine ? (
                <a href={file.href} className={linkClass}>
                  <FaDownload
                    aria-hidden="true"
                    className="size-3.5 shrink-0"
                  />
                  {downloadLabel(file)} for {mine.name}
                </a>
              ) : (
                <Link
                  href={mine ? `/download#${mine.platform}` : '/download'}
                  className={linkClass}
                >
                  View downloads{' '}
                  <FaArrowRight aria-hidden="true" className="size-3" />
                </Link>
              )}
            </li>
            <li>
              <h3 className="font-semibold">3. Sign in</h3>
              <p className="my-2 text-sm text-fd-muted-foreground">
                Sign in as a viewer on that server, or approve the Quick Connect
                code shown on your TV if the server supports it.
              </p>
              <Link href="/apps" className={linkClass}>
                App sign-in guide{' '}
                <FaArrowRight aria-hidden="true" className="size-3" />
              </Link>
            </li>
          </ol>
        </div>
        <nav
          aria-label="Devices"
          className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2"
        >
          {options.map((option) => {
            const Icon = PLATFORM_ICONS[option.platform];
            return (
              <Link
                key={option.platform}
                href={`/download#${option.platform}`}
                className={cn(
                  'flex min-h-16 min-w-0 items-center gap-3 rounded-xl border bg-fd-card p-3 hover:border-brand-500/70 focus-visible:outline-2 focus-visible:outline-offset-4',
                  option.platform === mine?.platform
                    ? 'border-brand-500/70'
                    : 'border-fd-border'
                )}
              >
                <Icon aria-hidden="true" className="size-5 shrink-0" />
                <span className="min-w-0">
                  <span className="block text-sm font-semibold">
                    {option.name}
                  </span>
                  <span className="block text-xs text-fd-muted-foreground">
                    {option.release
                      ? `Published v${option.release.version}`
                      : option.app
                        ? 'Browse releases'
                        : 'Connect to your server'}
                  </span>
                </span>
              </Link>
            );
          })}
        </nav>
      </div>
    </section>
  );
}
