import { HomePage, homeMetadata } from '@/components/home-page';
export const metadata = homeMetadata('pt-br');
export default function Page() {
  return <HomePage locale="pt-br" />;
}
