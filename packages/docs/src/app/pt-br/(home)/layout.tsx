import { HomeLayout } from 'fumadocs-ui/layouts/home';
import { SiteFooter } from '@/components/site-footer';
import { baseOptions } from '@/lib/layout.shared';
export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <HomeLayout {...baseOptions('pt-br', true)}>
      {children}
      <SiteFooter locale="pt-br" />
    </HomeLayout>
  );
}
