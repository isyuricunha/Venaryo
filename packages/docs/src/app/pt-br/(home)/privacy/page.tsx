import Link from 'next/link';
import type { Metadata } from 'next';
import { localizedAlternates, canonical, sharedOpenGraph } from '@/lib/site';
export const metadata: Metadata = {
  title: 'Privacidade',
  description:
    'O que compartilhar com o operador do servidor ou em um fórum público de suporte.',
  alternates: localizedAlternates('/privacy', 'pt-br'),
  openGraph: {
    ...sharedOpenGraph,
    locale: 'pt_BR',
    url: canonical('/pt-br/privacy'),
  },
};
export default function Page() {
  return (
    <main className="mx-auto w-full max-w-3xl flex-1 px-5 py-14 sm:px-8">
      <h1 className="mb-6 text-4xl font-semibold tracking-tight">
        Privacidade
      </h1>
      <article className="prose max-w-none">
        <p>
          Você pode consultar esta documentação sem entrar em uma conta. O
          GitHub hospeda o site no Pages; a{' '}
          <a href="https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement">
            declaração de privacidade do GitHub
          </a>{' '}
          se aplica ao serviço.
        </p>
        <p>
          Sua instância do Venaryo é separada. O operador controla os dados das
          contas, perfis, histórico de reprodução, logs e retenção dos dados.
          Fale diretamente com ele para solicitar acesso ou exclusão. O projeto
          de documentação não pode redefinir a conta de um servidor operado por
          terceiros.
        </p>
        <p>
          Ao relatar um problema, nunca inclua um convite, senha, manifesto
          privado, URL de mídia assinada ou banco de dados completo. Confira{' '}
          <Link href="/pt-br/troubleshooting">o que incluir no relato</Link>.
        </p>
      </article>
    </main>
  );
}
