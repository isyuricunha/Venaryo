import { localizedPath, text, type Locale } from '@/lib/i18n';
import Link from 'next/link';

export function SiteFooter({ locale = 'en' }: { locale?: Locale }) {
  return (
    <footer className="border-t border-fd-border">
      <div className="mx-auto w-full max-w-5xl px-5 py-8 text-sm text-fd-muted-foreground sm:px-8">
        <p>
          {text(
            locale,
            'Venaryo is an independent fork of',
            'Venaryo é um fork independente do'
          )}{' '}
          <a
            href="https://github.com/Viren070/AIOStreams"
            className="underline underline-offset-4"
          >
            {text(
              locale,
              'AIOStreams by Viren070 and contributors',
              'AIOStreams de Viren070 e colaboradores'
            )}
          </a>
          .
        </p>
        <nav
          aria-label={text(
            locale,
            'Project information',
            'Informações sobre o projeto'
          )}
          className="mt-3 flex flex-wrap gap-x-5 gap-y-3"
        >
          <Link
            href={localizedPath('/credits', locale)}
            className="hover:underline"
          >
            {text(locale, 'Credits and license', 'Créditos e licença')}
          </Link>
          <Link
            href={localizedPath('/privacy', locale)}
            className="hover:underline"
          >
            {text(locale, 'Privacy', 'Privacidade')}
          </Link>
          <Link
            href={localizedPath('/troubleshooting', locale)}
            className="hover:underline"
          >
            {text(locale, 'Support', 'Suporte')}
          </Link>
          <a
            href="https://github.com/isyuricunha/Venaryo"
            className="hover:underline"
          >
            {text(locale, 'Venaryo on GitHub', 'Venaryo no GitHub')}
          </a>
        </nav>
      </div>
    </footer>
  );
}
