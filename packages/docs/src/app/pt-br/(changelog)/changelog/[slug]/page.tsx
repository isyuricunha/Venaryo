import {
  ChangelogEntryPage,
  changelogParams,
  changelogEntryMetadata,
} from '@/components/changelog-entry';
type Props = { params: Promise<{ slug: string }> };
export const dynamicParams = false;
export function generateStaticParams() {
  return changelogParams('pt-br');
}
export async function generateMetadata({ params }: Props) {
  return changelogEntryMetadata((await params).slug, 'pt-br');
}
export default async function Page({ params }: Props) {
  return <ChangelogEntryPage slug={(await params).slug} locale="pt-br" />;
}
