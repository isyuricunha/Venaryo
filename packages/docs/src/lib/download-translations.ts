import { localizedPath, type Locale } from './i18n';
import { type DownloadOption } from './downloads';

const pt: Record<string, string> = {
  Computers: 'Computadores',
  'Phones and tablets': 'Celulares e tablets',
  'TVs and streaming devices': 'TVs e dispositivos de streaming',
  'Anywhere else': 'Outros dispositivos',
  'Windows 10 or 11': 'Windows 10 ou 11',
  'x64 installer': 'Instalador x64',
  'Intel or AMD PCs': 'Computadores Intel ou AMD',
  'ARM64 installer': 'Instalador ARM64',
  'Snapdragon and other Arm PCs': 'Computadores Snapdragon e outros Arm',
  'x64 portable ZIP': 'ZIP portátil x64',
  'ARM64 portable ZIP': 'ZIP portátil ARM64',
  'No installation': 'Sem instalação',
  'Prefer the installer for Discord sign-in. The portable ZIP does not register the browser return link.':
    'Prefira o instalador para entrar pelo Discord. O ZIP portátil não registra o link de retorno do navegador.',
  'Apple silicon or Intel Macs': 'Macs com Apple silicon ou Intel',
  'Apple silicon installer': 'Instalador Apple silicon',
  'Macs with an Apple chip': 'Macs com chip Apple',
  'Intel installer': 'Instalador Intel',
  'Intel Macs': 'Macs Intel',
  'Apple silicon ZIP': 'ZIP Apple silicon',
  'Intel ZIP': 'ZIP Intel',
  'Portable archive': 'Arquivo portátil',
  'Check About This Mac for your chip type. Follow the release instructions and your Mac’s security policy.':
    'Confira o tipo de chip em Sobre Este Mac. Siga as instruções da versão e a política de segurança do seu Mac.',
  '64-bit x64 or ARM64 Linux': 'Linux de 64 bits x64 ou ARM64',
  'Arm computers': 'Computadores Arm',
  'x64 Debian package': 'Pacote Debian x64',
  'ARM64 Debian package': 'Pacote Debian ARM64',
  'Debian and Ubuntu': 'Debian e Ubuntu',
  'Debian and Ubuntu on Arm': 'Debian e Ubuntu em Arm',
  'Make an AppImage executable before opening it; it uses the Desktop update feed. Install newer Debian packages over the existing installation.':
    'Torne o AppImage executável antes de abri-lo; ele usa o feed de atualizações do Desktop. Instale os pacotes Debian mais novos sobre a instalação existente.',
  'Compatible Android phones and tablets':
    'Celulares e tablets Android compatíveis',
  '64-bit ARM operating system': 'Sistema operacional ARM de 64 bits',
  '32-bit ARM operating system': 'Sistema operacional ARM de 32 bits',
  '64-bit x86 devices or emulators':
    'Dispositivos ou emuladores x86 de 64 bits',
  'Most recent phones use arm64-v8a. Choose the APK matching your device’s operating system.':
    'A maioria dos celulares recentes usa arm64-v8a. Escolha o APK correspondente ao sistema operacional do seu dispositivo.',
  'iPhone and iPad': 'iPhone e iPad',
  'Safari or a compatible Jellyfin client':
    'Safari ou um cliente Jellyfin compatível',
  'Open the address of your own Venaryo server in a browser, or use its supported Jellyfin connection. There is no native iOS installer.':
    'Abra o endereço do seu servidor Venaryo no navegador ou use uma conexão Jellyfin compatível. Não há instalador nativo para iOS.',
  'Android TV, TV Box and Fire TV': 'Android TV, TV Box e Fire TV',
  'Android 7+ on ARM; compatible Android-based Fire OS, not Vega OS':
    'Android 7 ou superior em ARM; Fire OS compatível baseado em Android, não Vega OS',
  'Universal ARM': 'ARM universal',
  'Includes both ARM architectures': 'Inclui as duas arquiteturas ARM',
  'Dedicated remote-friendly TV edition with its own app identity and TV update channel. Choose the TV operating system’s architecture, not just its CPU. Universal includes ARMv7 and ARM64, not x86 or Vega OS.':
    'Edição dedicada para TV e controle remoto, com identidade e canal de atualização próprios. Escolha a arquitetura do sistema operacional da TV, não apenas da CPU. A versão universal inclui ARMv7 e ARM64, não x86 nem Vega OS.',
  'No dedicated TV APK is recorded in this release snapshot. Existing compatible mobile Android installations can keep using their normal updates.':
    'Nenhum APK dedicado para TV consta neste índice de versões. Instalações Android Mobile já existentes e compatíveis podem continuar recebendo suas atualizações habituais.',
  'Designed for low-powered ARM TV devices; actual memory, resolutions, codecs and playback performance depend on the hardware.':
    'Projetado para dispositivos ARM de TV modestos; memória disponível, resoluções, codecs e desempenho de reprodução dependem do hardware.',
  'Targets webOS 23 or later': 'Projetado para webOS 23 ou superior',
  'Download IPK': 'Baixar IPK',
  'Native LG package': 'Pacote nativo LG',
  'Install with Developer Mode and the webOS CLI. Keep Developer Mode active to retain sideloaded apps.':
    'Instale pelo Modo de Desenvolvedor e pela CLI do webOS. Mantenha o modo ativo para conservar os aplicativos instalados manualmente.',
  'Physical TV model compatibility has not been certified.':
    'A compatibilidade com modelos físicos de TV ainda não foi certificada.',
  'Targets Tizen 7 or later': 'Projetado para Tizen 7 ou superior',
  'Download WGT': 'Baixar WGT',
  'Unsigned native Samsung package': 'Pacote nativo Samsung sem assinatura',
  'Use Tizen Studio to sign the widget for your TV, then install the signed package.':
    'Use o Tizen Studio para assinar o widget para sua TV e instale o pacote assinado.',
  'An unsigned WGT cannot be installed as-is. Physical TV model compatibility has not been certified.':
    'O WGT sem assinatura não pode ser instalado diretamente. A compatibilidade com modelos físicos de TV ainda não foi certificada.',
  'Roku TV, stick or streaming player in Developer Mode':
    'Roku TV, stick ou player de streaming em Modo de Desenvolvedor',
  'Download Roku ZIP': 'Baixar ZIP para Roku',
  'Native Roku package': 'Pacote nativo Roku',
  'Upload the ZIP intact through the Roku development installer. Only one sideloaded app can be installed at a time.':
    'Envie o ZIP intacto pelo instalador de desenvolvimento do Roku. É possível manter apenas um aplicativo instalado manualmente por vez.',
  'Physical Roku model compatibility has not been certified.':
    'A compatibilidade com modelos físicos de Roku ainda não foi certificada.',
  'Any browser': 'Qualquer navegador',
  'Nothing to install': 'Nada para instalar',
  'Open the web player address provided by your Venaryo server operator. No separate public web player is required.':
    'Abra o endereço do player web fornecido pelo operador do servidor Venaryo. Não é necessário um player web público separado.',
  'Android installation guide': 'Guia de instalação no Android',
  'Desktop installation guide': 'Guia de instalação no computador',
  'Connect a Jellyfin app': 'Conecte um aplicativo Jellyfin',
  'Android TV installation guide': 'Guia de instalação na Android TV',
  'LG installation guide': 'Guia de instalação na LG',
  'Samsung installation guide': 'Guia de instalação na Samsung',
  'Roku installation guide': 'Guia de instalação no Roku',
  'Connect in a browser': 'Conecte-se pelo navegador',
};
export function downloadText(locale: Locale, value: string): string {
  return locale === 'pt-br' ? (pt[value] ?? value) : value;
}
export function localizeDownloads(
  options: DownloadOption[],
  locale: Locale
): DownloadOption[] {
  if (locale === 'en') return options;
  const t = (value: string) => downloadText(locale, value);
  return options.map((option) => ({
    ...option,
    name: t(option.name),
    requirement: t(option.requirement),
    notes: option.notes.map(t),
    caveat: option.caveat ? t(option.caveat) : undefined,
    files: option.files.map((file) => ({
      ...file,
      label: t(file.label),
      detail: t(file.detail),
    })),
    guide: {
      ...option.guide,
      label: t(option.guide.label),
      href: localizedPath(option.guide.href, locale),
    },
  }));
}
