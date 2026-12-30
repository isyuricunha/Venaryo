import { SiteRoot, siteMetadata } from '@/components/site-root';
export const metadata = siteMetadata('pt-br');
export default function Layout({ children }: { children: React.ReactNode }) {
  return <SiteRoot locale="pt-br">{children}</SiteRoot>;
}
