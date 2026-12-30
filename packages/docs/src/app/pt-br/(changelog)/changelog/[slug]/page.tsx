import {ChangelogEntryPage, changelogParams, changelogEntryMetadata} from '@/components/changelog-entry';
type Props = {params: Promise<{slug: string}> };
export const dynamicParams = false;
export const generateStaticParams = changelogParams;
export async function generateMetadata({params}: Props) { return changelogEntryMetadata((await params).slug, 'pt-br'); }
export default async function Page({params}: Props){return <ChangelogEntryPage slug={(await params).slug} locale="pt-br" />;}
