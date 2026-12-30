import {
  Document,
  documentMetadata,
  documentParams,
} from '@/components/document-page';
type Props = { params: Promise<{ slug: string[] }> };
export const dynamicParams = false;
export function generateStaticParams() {
  return documentParams('en');
}
export async function generateMetadata({ params }: Props) {
  return documentMetadata((await params).slug, 'en');
}
export default async function Page({ params }: Props) {
  return <Document locale="en" slug={(await params).slug} />;
}
