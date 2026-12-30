import Link from 'next/link';
import { text, localizedPath, type Locale } from '@/lib/i18n';
import type { Metadata } from 'next';
import { ArrowRight, Download, MonitorPlay, Server } from 'lucide-react';
import { localizedAlternates, canonical, sharedOpenGraph } from '@/lib/site';

export function homeMetadata(locale: Locale): Metadata {
  return {
    title: text(locale, 'Documentation', 'Documentação'),
    description: text(
      locale,
      'Connect to a Venaryo server, install the apps, or run an instance of your own.',
      'Conecte-se a um servidor Venaryo, instale os aplicativos ou hospede sua própria instância.'
    ),
    alternates: localizedAlternates('/', locale),
    openGraph: {
      ...sharedOpenGraph,
      locale: locale === 'pt-br' ? 'pt_BR' : 'en_US',
      url: canonical(localizedPath('/', locale)),
    },
  };
}

const paths = (locale: Locale) => [
  {
    title: text(locale, 'Connect to a server', 'Conecte-se a um servidor'),
    href: '/getting-started',
    icon: MonitorPlay,
    text: text(
      locale,
      'Have an invite or a player address? Start here to sign in and watch your first title.',
      'Tem um convite ou o endereço de um player? Comece aqui, entre na sua conta e assista ao primeiro título.'
    ),
  },
  {
    title: text(locale, 'Download the apps', 'Baixe os aplicativos'),
    href: '/download',
    icon: Download,
    text: text(
      locale,
      'Find the right installer for your computer or Android device and check how updates work.',
      'Encontre o instalador certo para seu computador ou dispositivo Android e saiba como funcionam as atualizações.'
    ),
  },
  {
    title: text(locale, 'Run your own server', 'Hospede seu próprio servidor'),
    href: '/getting-started/deployment',
    icon: Server,
    text: text(
      locale,
      'Start with Docker Compose on Linux, add your catalogs, and give viewers their own profiles.',
      'Comece com o Docker Compose no Linux, adicione seus catálogos e crie perfis para quem vai assistir.'
    ),
  },
];

export function HomePage({ locale }: { locale: Locale }) {
  return (
    <main className="mx-auto w-full max-w-5xl flex-1 px-5 py-14 sm:px-8 sm:py-24">
      <header className="max-w-3xl">
        <p className="mb-4 text-sm font-medium text-fd-muted-foreground">
          {text(locale, 'Venaryo / Documentation', 'Venaryo / Documentação')}
        </p>
        <h1 className="text-4xl font-semibold tracking-tight sm:text-6xl">
          {text(locale, 'Your Venaryo guide', 'Seu guia do Venaryo')}
        </h1>
        <p className="mt-5 max-w-2xl text-lg leading-relaxed text-fd-muted-foreground">
          {text(
            locale,
            'Watch on a server you trust. Connect the web player or a native app to the same catalogs, and pick up in your own profile.',
            'Assista em um servidor de confiança. Conecte o player web ou um aplicativo nativo aos mesmos catálogos e continue de onde parou no seu perfil.'
          )}
        </p>
      </header>
      <section
        aria-label={text(locale, 'Getting started', 'Primeiros passos')}
        className="mt-12 grid gap-3 md:grid-cols-3"
      >
        {paths(locale).map(({ title, href, icon: Icon, text }) => (
          <Link
            key={href}
            href={localizedPath(href, locale)}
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
          {text(locale, 'Already using Venaryo?', 'Já usa o Venaryo?')}
        </h2>
        <nav
          aria-label={text(
            locale,
            'Frequently used guides',
            'Guias mais utilizados'
          )}
          className="mt-3 flex flex-wrap gap-x-6 gap-y-3 text-sm"
        >
          <Link
            className="underline underline-offset-4"
            href={localizedPath('/apps/playback', locale)}
          >
            {text(
              locale,
              'Choose a playback version',
              'Escolha uma versão para reproduzir'
            )}
          </Link>
          <Link
            className="underline underline-offset-4"
            href={localizedPath('/configuration/accounts', locale)}
          >
            {text(locale, 'Invite a viewer', 'Convide alguém para assistir')}
          </Link>
          <Link
            className="underline underline-offset-4"
            href={localizedPath('/troubleshooting', locale)}
          >
            {text(locale, 'Troubleshoot an issue', 'Resolva um problema')}
          </Link>
        </nav>
      </section>
    </main>
  );
}
