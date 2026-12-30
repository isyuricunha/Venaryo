import {
  Document,
  documentMetadata,
  documentParams,
} from '@/components/document-page';
type Props = { params: Promise<{ slug: string[] }> };
export const dynamicParams = false;
export function generateStaticParams() {
  return documentParams('pt-br');
}
export async function generateMetadata({ params }: Props) {
  return documentMetadata((await params).slug, 'pt-br');
}
export default async function Page({ params }: Props) {
  return <Document locale="pt-br" slug={(await params).slug} />;
}
