import { DownloadPage, downloadMetadata } from '@/components/download-page';
export const metadata = downloadMetadata('en');
export default function Page() {
  return <DownloadPage locale="en" />;
}
