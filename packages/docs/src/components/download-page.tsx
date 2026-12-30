import { localizedPath, text, type Locale } from '@/lib/i18n';
import { localizeDownloads } from '@/lib/download-translations';
import type { Metadata } from 'next';
import { DownloadPicker } from '@/components/download-picker';
import { ALL_RELEASES, buildDownloads } from '@/lib/downloads';
import snapshot from '@/lib/releases.generated.json';
import { localizedAlternates, canonical, sharedOpenGraph } from '@/lib/site';

export function downloadMetadata(locale: Locale): Metadata {
  return {
    title: text(locale, 'Download Venaryo', 'Baixar Venaryo'),
    description: text(
      locale,
      'Stable Venaryo packages for Windows, macOS, Linux, Android, Android TV, LG webOS, Samsung Tizen, and Roku.',
      'Pacotes estáveis do Venaryo para Windows, macOS, Linux, Android, Android TV, LG webOS, Samsung Tizen e Roku.'
    ),
    alternates: localizedAlternates('/download', locale),
    openGraph: {
      ...sharedOpenGraph,
      locale: locale === 'pt-br' ? 'pt_BR' : 'en_US',
      url: canonical(localizedPath('/download', locale)),
    },
  };
}

export function DownloadPage({ locale }: { locale: Locale }) {
  return (
    <div
      id="download-page"
      className="mx-auto w-full min-w-0 max-w-5xl flex-1 px-5 py-14 sm:px-8 sm:py-20"
    >
      <header className="max-w-3xl">
        <p className="mb-3 text-sm font-medium tracking-wide text-fd-muted-foreground">
          {text(locale, 'VENARYO / APPS', 'VENARYO / APLICATIVOS')}
        </p>
        <h1 className="text-4xl font-semibold tracking-tight sm:text-5xl">
          {text(locale, 'Download Venaryo', 'Baixe o Venaryo')}
        </h1>
        <p className="mt-4 text-lg leading-relaxed text-fd-muted-foreground">
          {text(
            locale,
            'Watch on the device you already use. Install a native Venaryo app or open the web player address provided by your server operator.',
            'Assista no seu dispositivo de sempre. Instale um aplicativo nativo do Venaryo ou abra o endereço do player web fornecido pelo operador do servidor.'
          )}
        </p>
        <p className="mt-3 text-sm leading-relaxed text-fd-muted-foreground">
          {text(
            locale,
            'Each version below comes from the published stable release recorded when these docs were built. Check',
            'Cada versão abaixo corresponde à versão estável publicada registrada na última compilação desta documentação. Consulte'
          )}{' '}
          <a
            href={ALL_RELEASES}
            className="font-medium underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4"
          >
            GitHub Releases
          </a>{' '}
          {text(
            locale,
            'for newer builds. TV packages are developer installations, not store listings.',
            'para verificar versões mais recentes. Os pacotes para TV são instalados em modo de desenvolvedor, não pelas lojas.'
          )}
        </p>
      </header>
      <DownloadPicker
        locale={locale}
        options={localizeDownloads(buildDownloads(snapshot), locale)}
      />
      <section className="mt-8 border-t border-fd-border pt-6">
        <h2 className="text-lg font-semibold">
          {text(
            locale,
            'Keep your app up to date',
            'Mantenha seu aplicativo atualizado'
          )}
        </h2>
        <p className="mt-2 text-sm leading-relaxed text-fd-muted-foreground">
          {text(
            locale,
            'Desktop and mobile Android installers use independent stable update feeds. The dedicated Android TV edition checks the grouped TV release channel. For LG, Samsung or Roku, install a newer compatible TV package manually. Server, Desktop, mobile Android and grouped TV versions are independent.',
            'Os instaladores Desktop e Android Mobile usam feeds estáveis independentes. A edição dedicada para Android TV consulta o canal agrupado de versões para TV. Na LG, Samsung ou Roku, instale manualmente um pacote mais novo e compatível. As versões Server, Desktop, Android Mobile e TV são independentes.'
          )}
        </p>
        <p className="mt-3 text-sm">
          <a
            className="font-medium underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4"
            href={ALL_RELEASES}
          >
            {text(
              locale,
              'Browse published release history',
              'Consulte o histórico de versões publicadas'
            )}
          </a>
        </p>
      </section>
    </div>
  );
}
