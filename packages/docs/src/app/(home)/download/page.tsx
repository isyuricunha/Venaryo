import Link from 'next/link';
import type { Metadata } from 'next';
import {
  ALL_RELEASES as releases,
  DOWNLOADS,
  type Platform,
} from '@/lib/downloads';
import { canonical, sharedOpenGraph } from '@/lib/site';

export const metadata: Metadata = {
  title: 'Download Venaryo',
  description: 'Stable installers for Windows, macOS, Linux and Android.',
  alternates: { canonical: canonical('/download') },
  openGraph: { ...sharedOpenGraph, url: canonical('/download') },
};

// Only these fork-owned packages belong on the stable download page.
const guidance: Partial<Record<Platform, string>> = {
  windows:
    'Use the installer if you sign in through Discord. A portable ZIP does not register the browser return link.',
  mac: 'About This Mac shows whether your computer has an Apple chip or an Intel processor.',
  linux:
    'The AppImage uses the Desktop update feed. To update a Debian installation, install the newer .deb over the existing one.',
  android:
    'Most newer phones use ARM 64-bit. For Android TV and Fire TV, use the architecture of the operating system.',
};
const choices = DOWNLOADS.filter(({ platform }) => guidance[platform]);

export default function DownloadPage() {
  return (
    <main className="mx-auto w-full max-w-4xl flex-1 px-5 py-14 sm:px-8 sm:py-20">
      <h1 className="text-4xl font-semibold tracking-tight sm:text-5xl">
        Download Venaryo
      </h1>
      <p className="mt-4 max-w-2xl text-lg text-fd-muted-foreground">
        Choose a stable installer for the device where you watch. Have your
        server address ready. If you watch in a browser, open that address
        instead of installing an app.
      </p>
      <div className="mt-10 grid gap-4 md:grid-cols-2">
        {choices.map(({ platform, name, files, guide }) => (
          <section
            key={platform}
            id={platform}
            className="scroll-mt-24 rounded-2xl border border-fd-border bg-fd-card p-5"
          >
            <h2 className="text-xl font-semibold">{name}</h2>
            <p className="my-3 text-sm text-fd-muted-foreground">
              {guidance[platform]}
            </p>
            <ul className="space-y-2">
              {files
                .filter(({ href }) => !href.endsWith('.zip'))
                .map(({ label, href }) => (
                  <li key={href}>
                    <a href={href} className="underline underline-offset-4">
                      {label}
                    </a>
                  </li>
                ))}
            </ul>
            <Link
              href={guide.href}
              className="mt-5 inline-block text-sm font-medium underline underline-offset-4"
            >
              {name} setup and updates
            </Link>
          </section>
        ))}
      </div>
      <section className="mt-8 border-t border-fd-border pt-6">
        <h2 className="text-lg font-semibold">Release feeds</h2>
        <p className="mt-2 text-sm leading-relaxed">
          The{' '}
          <a className="underline" href={`${releases}/tag/venaryo-desktop`}>
            Desktop feed
          </a>{' '}
          and{' '}
          <a className="underline" href={`${releases}/tag/venaryo-android`}>
            Android feed
          </a>{' '}
          point to the current stable builds. Server and app version numbers are
          independent. For a specific past build, use the{' '}
          <a className="underline" href={releases}>
            versioned releases
          </a>
          .
        </p>
      </section>
    </main>
  );
}
