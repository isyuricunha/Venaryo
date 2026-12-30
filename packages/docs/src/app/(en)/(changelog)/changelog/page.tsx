import {
  ChangelogIndex,
  changelogMetadata,
} from '@/components/changelog-index';
export const metadata = changelogMetadata('en');
export default function Page() {
  return <ChangelogIndex locale="en" />;
}
