import {
  ChangelogIndex,
  changelogMetadata,
} from '@/components/changelog-index';
export const metadata = changelogMetadata('pt-br');
export default function Page() {
  return <ChangelogIndex locale="pt-br" />;
}
