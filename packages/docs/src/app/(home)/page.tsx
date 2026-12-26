import Link from 'next/link';
import type { Metadata } from 'next';
import { ArrowRight, Download, MonitorPlay, Server } from 'lucide-react';
import { canonical, sharedOpenGraph } from '@/lib/site';

export const metadata: Metadata = {
  title: 'Documentation',
  description:
    'Connect to a Venaryo server, install the apps, or run an instance of your own.',
  alternates: { canonical: canonical('/') },
  openGraph: { ...sharedOpenGraph, url: canonical('/') },
};

const paths = [
  {
    title: 'Connect to a server',
    href: '/getting-started',
    icon: MonitorPlay,
    text: 'Have an invite or a player address? Start here to sign in and watch your first title.',
  },
  {
    title: 'Download the apps',
    href: '/download',
    icon: Download,
    text: 'Find the right installer for your computer or Android device and check how updates work.',
  },
  {
    title: 'Run your own server',
    href: '/getting-started/deployment',
    icon: Server,
    text: 'Start with Docker Compose on Linux, add your catalogs, and give viewers their own profiles.',
  },
];

export default function HomePage() {
  return (
    <main className="mx-auto w-full max-w-5xl flex-1 px-5 py-14 sm:px-8 sm:py-24">
      <header className="max-w-3xl">
        <p className="mb-4 text-sm font-medium text-fd-muted-foreground">
          Venaryo / Documentation
        </p>
        <h1 className="text-4xl font-semibold tracking-tight sm:text-6xl">
          Your Venaryo guide
        </h1>
        <p className="mt-5 max-w-2xl text-lg leading-relaxed text-fd-muted-foreground">
          Watch on a server you trust. Connect the web player or a native app to
          the same catalogs, and pick up in your own profile.
        </p>
      </header>
      <section
        aria-label="Getting started"
        className="mt-12 grid gap-3 md:grid-cols-3"
      >
        {paths.map(({ title, href, icon: Icon, text }) => (
          <Link
            key={href}
            href={href}
            className="group rounded-2xl border border-fd-border bg-fd-card p-6 text-fd-card-foreground hover:border-fd-muted-foreground focus-visible:outline-2 focus-visible:outline-offset-4"
          >
            <Icon aria-hidden="true" className="mb-8 size-6" />
            <h2 className="flex items-center justify-between gap-2 text-xl font-semibold tracking-tight">
              {title}
              <ArrowRight aria-hidden="true" className="size-4 shrink-0" />
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-fd-muted-foreground">
              {text}
            </p>
          </Link>
        ))}
      </section>
      <section
        aria-labelledby="help-links"
        className="mt-12 border-t border-fd-border pt-6"
      >
        <h2 id="help-links" className="text-lg font-semibold">
          Already using Venaryo?
        </h2>
        <nav
          aria-label="Frequently used guides"
          className="mt-3 flex flex-wrap gap-x-6 gap-y-3 text-sm"
        >
          <Link className="underline underline-offset-4" href="/apps/playback">
            Choose a playback version
          </Link>
          <Link
            className="underline underline-offset-4"
            href="/configuration/accounts"
          >
            Invite a viewer
          </Link>
          <Link
            className="underline underline-offset-4"
            href="/troubleshooting"
          >
            Troubleshoot an issue
          </Link>
        </nav>
      </section>
    </main>
  );
}
