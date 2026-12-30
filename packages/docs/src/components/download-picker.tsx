'use client';

import { text, type Locale } from '@/lib/i18n';
import { downloadText } from '@/lib/download-translations';
import Link from 'next/link';
import { FaArrowDown, FaArrowRight, FaDownload } from 'react-icons/fa6';
import { LuInfo } from 'react-icons/lu';
import {
  ALL_RELEASES,
  CATEGORIES,
  downloadLabel,
  type DownloadFile,
  type DownloadOption,
} from '@/lib/downloads';
import { PLATFORM_ICONS, usePlatform } from '@/lib/platform';
import { cn } from '@/lib/cn';

const focus = 'focus-visible:outline-2 focus-visible:outline-offset-4';
const primaryButton =
  'inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-fd-foreground px-4 py-2.5 text-sm font-semibold text-fd-background hover:bg-fd-foreground/85 ' +
  focus;
const textLink =
  'inline-flex min-h-8 items-center gap-1.5 break-words text-sm font-medium underline decoration-fd-border underline-offset-4 hover:decoration-current ' +
  focus;

/** All links are present in the exported HTML; detection is an enhancement. */
export function DownloadPicker({
  options,
  locale = 'en',
}: {
  options: DownloadOption[];
  locale?: Locale;
}) {
  const { detected, ready } = usePlatform();
  const mine = options.find((option) => option.platform === detected?.platform);
  const suggested =
    detected?.file != null ? mine?.files[detected.file] : undefined;
  return (
    <>
      <aside
        aria-label={text(
          locale,
          'Find your device',
          'Encontre seu dispositivo'
        )}
        className="mt-8 flex min-w-0 flex-col gap-4 rounded-2xl border border-fd-border bg-fd-card px-5 py-4 sm:flex-row sm:items-center sm:justify-between"
      >
        <div className="min-w-0">
          <p className="text-xs font-semibold uppercase tracking-wider text-fd-muted-foreground">
            {mine && ready
              ? text(locale, 'Your device', 'Seu dispositivo')
              : text(
                  locale,
                  'Choose the device where you watch',
                  'Escolha onde você assiste'
                )}
          </p>
          <p className="mt-1 text-lg font-semibold">
            {mine && ready
              ? mine.name
              : text(
                  locale,
                  'Find your installer below',
                  'Encontre seu instalador abaixo'
                )}
          </p>
          {mine && ready && (
            <p className="mt-1 text-sm text-fd-muted-foreground">
              {suggested?.href
                ? suggested.detail
                : text(
                    locale,
                    'Select the package that matches your operating system.',
                    'Selecione o pacote correspondente ao seu sistema operacional.'
                  )}
            </p>
          )}
        </div>
        <a
          href={suggested?.href ?? (mine ? `#${mine.platform}` : '#all')}
          className={primaryButton}
        >
          {suggested?.href ? (
            <>
              <FaDownload aria-hidden="true" className="size-3.5 shrink-0" />
              <span>{downloadLabel(suggested, locale)}</span>
            </>
          ) : (
            <>
              <span>
                {mine
                  ? text(locale, 'View this device', 'Ver este dispositivo')
                  : text(locale, 'All platforms', 'Todas as plataformas')}
              </span>
              <FaArrowDown aria-hidden="true" className="size-3.5 shrink-0" />
            </>
          )}
        </a>
      </aside>

      <nav
        aria-label={text(
          locale,
          'Download categories',
          'Categorias de download'
        )}
        className="mt-6 flex flex-wrap gap-2 text-sm"
      >
        {CATEGORIES.map(({ id, name }) => (
          <a
            key={id}
            href={`#category-${id}`}
            className={cn(
              'rounded-full border border-fd-border px-3 py-2 hover:bg-fd-muted',
              focus
            )}
          >
            {downloadText(locale, name)}
          </a>
        ))}
      </nav>

      <div id="all" className="mt-10 flex scroll-mt-24 flex-col gap-10">
        {CATEGORIES.map((category) => (
          <section
            key={category.id}
            id={`category-${category.id}`}
            aria-labelledby={`category-title-${category.id}`}
            className="scroll-mt-24"
          >
            <h2
              id={`category-title-${category.id}`}
              className="mb-4 text-xl font-semibold tracking-tight"
            >
              {downloadText(locale, category.name)}
            </h2>
            <div className="grid min-w-0 gap-4 md:grid-cols-2">
              {options
                .filter((option) => option.category === category.id)
                .map((option) => (
                  <PlatformCard
                    key={option.platform}
                    option={option}
                    locale={locale}
                    yours={option.platform === mine?.platform}
                  />
                ))}
            </div>
          </section>
        ))}
      </div>
    </>
  );
}

export function Caveat({
  children,
  className,
}: {
  children: string;
  className?: string;
}) {
  return (
    <p
      className={cn(
        'flex items-start gap-2 rounded-lg bg-fd-muted/70 px-3 py-2 text-xs leading-relaxed text-fd-muted-foreground',
        className
      )}
    >
      <LuInfo aria-hidden="true" className="mt-px size-4 shrink-0" />
      <span>{children}</span>
    </p>
  );
}

function PlatformCard({
  option,
  yours,
  locale,
}: {
  option: DownloadOption;
  yours: boolean;
  locale: Locale;
}) {
  const Icon = PLATFORM_ICONS[option.platform];
  const main = option.files.filter((file) => file.kind !== 'portable');
  const portable = option.files.filter((file) => file.kind === 'portable');
  const release = option.release;
  const missing = option.files.some((file) => !file.href);
  return (
    <article
      id={option.platform}
      aria-labelledby={`platform-title-${option.platform}`}
      className={cn(
        'flex min-w-0 scroll-mt-24 flex-col gap-4 rounded-2xl border bg-fd-card p-5',
        yours ? 'border-brand-500/70' : 'border-fd-border'
      )}
    >
      <header className="flex min-w-0 items-start gap-3">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-fd-border bg-fd-muted/50 text-xl">
          <Icon aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <h3
            id={`platform-title-${option.platform}`}
            className="flex flex-wrap items-center gap-2 text-lg font-semibold"
          >
            {option.name}
            {yours && (
              <span className="rounded-full border border-brand-500/40 px-2 py-0.5 text-xs font-medium">
                {text(locale, 'Your device', 'Seu dispositivo')}
              </span>
            )}
          </h3>
          <p className="mt-1 text-sm text-fd-muted-foreground">
            {option.requirement}
          </p>
          {release && (
            <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-fd-muted-foreground">
              <span className="rounded-full bg-fd-muted px-2 py-0.5 font-semibold text-fd-foreground">
                {text(locale, 'Stable', 'Estável')} v{release.version}
              </span>
              <time dateTime={release.publishedAt}>
                {text(locale, 'Published', 'Publicada em')}{' '}
                {release.publishedAt.slice(0, 10)}
              </time>
            </p>
          )}
        </div>
      </header>

      <p className="text-sm leading-relaxed text-fd-muted-foreground">
        {option.notes.join(' ')}
      </p>
      {option.caveat && <Caveat>{option.caveat}</Caveat>}

      {main.length > 0 && (
        <ul
          className="space-y-2"
          aria-label={text(
            locale,
            `${option.name} packages`,
            `Pacotes para ${option.name}`
          )}
        >
          {main.map((file) => (
            <li key={file.label}>
              <FileLink file={file} platform={option.name} locale={locale} />
            </li>
          ))}
        </ul>
      )}

      {portable.length > 0 && (
        <details className="rounded-xl border border-fd-border p-3">
          <summary className={cn('cursor-pointer text-sm font-medium', focus)}>
            {text(locale, 'Portable ZIP packages', 'Pacotes ZIP portáteis')}
          </summary>
          <ul className="mt-3 space-y-2">
            {portable.map((file) => (
              <li key={file.label}>
                <FileLink file={file} platform={option.name} locale={locale} />
              </li>
            ))}
          </ul>
        </details>
      )}

      {missing && (
        <p className="text-xs leading-relaxed text-fd-muted-foreground">
          {text(
            locale,
            'Some package links were not recorded in this documentation export. Browse the published releases to find a compatible stable package.',
            'Alguns links de pacotes não constam neste índice. Consulte as versões publicadas para encontrar um pacote estável e compatível.'
          )}
        </p>
      )}

      <footer className="mt-auto flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-fd-border pt-3">
        <Link href={option.guide.href} className={textLink}>
          {option.guide.label}
          <FaArrowRight aria-hidden="true" className="size-3 shrink-0" />
        </Link>
        {option.app && (
          <a href={release?.url ?? ALL_RELEASES} className={textLink}>
            {release
              ? text(locale, 'Release details', 'Detalhes da versão')
              : text(locale, 'Browse releases', 'Ver versões')}
          </a>
        )}
        {option.checksumHref && (
          <a href={option.checksumHref} className={textLink}>
            {text(locale, 'SHA-256 checksums', 'Somas SHA-256')}
          </a>
        )}
      </footer>
    </article>
  );
}

function FileLink({
  file,
  platform,
  locale,
}: {
  file: DownloadFile;
  platform: string;
  locale: Locale;
}) {
  const content = (
    <>
      <span className="min-w-0">
        <span className="block font-semibold">{file.label}</span>
        <span className="mt-0.5 block break-words text-xs text-fd-muted-foreground">
          {file.detail}
          {!file.href &&
            text(
              locale,
              ' · Link unavailable in this export',
              ' · Link indisponível neste índice'
            )}
        </span>
      </span>
      {file.href && (
        <FaDownload aria-hidden="true" className="size-3.5 shrink-0" />
      )}
    </>
  );
  const base =
    'flex min-h-12 min-w-0 items-center justify-between gap-3 rounded-xl border border-fd-border px-3 py-2.5 text-sm';
  return file.href ? (
    <a
      href={file.href}
      aria-label={`${downloadLabel(file, locale)} ${text(locale, 'for', 'para')} ${platform} — ${file.detail}`}
      className={cn(
        base,
        'hover:border-brand-500/60 hover:bg-brand-500/5',
        focus
      )}
    >
      {content}
    </a>
  ) : (
    <span className={cn(base, 'border-dashed bg-fd-muted/30')}>{content}</span>
  );
}
