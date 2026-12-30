import { ChangelogLayout } from '@/components/changelog-layout';
export default function Layout({ children }: { children: React.ReactNode }) {
  return <ChangelogLayout locale="pt-br">{children}</ChangelogLayout>;
}
