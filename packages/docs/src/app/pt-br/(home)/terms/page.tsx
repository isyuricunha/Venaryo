import Link from 'next/link';
import type { Metadata } from 'next';
import { localizedAlternates, canonical, sharedOpenGraph } from '@/lib/site';
export const metadata: Metadata = {
  title: 'Licença e uso',
  description:
    'Onde encontrar a licença do Venaryo e os termos de uma instância privada.',
  alternates: localizedAlternates('/terms', 'pt-br'),
  openGraph: {
    ...sharedOpenGraph,
    locale: 'pt_BR',
    url: canonical('/pt-br/terms'),
  },
};
export default function Page() {
  return (
    <main className="mx-auto w-full max-w-3xl flex-1 px-5 py-14 sm:px-8">
      <h1 className="mb-6 text-4xl font-semibold tracking-tight">
        Licença e uso
      </h1>
      <article className="prose max-w-none">
        <p>
          Venaryo é um software de código aberto sob a{' '}
          <a href="https://github.com/isyuricunha/Venaryo/blob/Venaryo/LICENSE">
            GNU Affero General Public License v3.0 only
          </a>
          . O projeto original do AIOStreams e os componentes de terceiros são
          reconhecidos nos{' '}
          <Link href="/pt-br/credits">créditos do projeto</Link>.
        </p>
        <p>
          Estes guias não concedem acesso a um catálogo de mídia nem a uma
          conta. Utilize somente fontes que você tem autorização para acessar,
          respeitando seus termos. Fale com o operador do servidor se tiver
          dúvidas sobre o acesso à instalação.
        </p>
      </article>
    </main>
  );
}
