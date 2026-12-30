import { DownloadPage, downloadMetadata } from '@/components/download-page';
export const metadata = downloadMetadata('pt-br');
export default function Page() {
  return <DownloadPage locale="pt-br" />;
}
