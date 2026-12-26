import { ImageResponse } from 'takumi-js/response';
import { generate as DefaultImage } from 'fumadocs-ui/og/takumi';
import { ogBrand, ogLogo } from '@/lib/og';

export const revalidate = false;

export function GET() {
  return new ImageResponse(
    <DefaultImage
      title="Venaryo documentation"
      description="Connect to your server, download an app or run your own instance."
      site="Venaryo"
      icon={<img src={ogLogo} width={56} height={56} alt="" />}
      primaryColor={ogBrand.wash}
      primaryTextColor={ogBrand.primaryText}
    />,
    { width: 1200, height: 630, format: 'webp' }
  );
}
