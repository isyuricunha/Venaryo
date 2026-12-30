import { getLLMText, source } from '@/lib/source';
import { notFound } from 'next/navigation';
export const revalidate = false;
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ slug: string[] }> }
) {
  const { slug } = await params;
  const page = source.getPage(slug.slice(0, -1), 'pt-br');
  if (!page) notFound();
  const prefix = page.path.endsWith('.pt-br.mdx')
    ? ''
    : '> Tradução ainda indisponível; conteúdo em inglês.\n\n';
  return new Response(prefix + (await getLLMText(page)), {
    headers: { 'Content-Type': 'text/markdown; charset=utf-8' },
  });
}
export function generateStaticParams() {
  return source
    .getPages('pt-br')
    .map((page) => ({ slug: [...page.slugs, 'index.mdx'] }));
}
