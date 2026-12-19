import React from 'react';
import { useServerInfo } from '@/lib/jellyfin/server-info';
import { CachedImage } from './cached-image';

/** The configuration's logo, or the product's when it has none or it fails. */
export function BrandLogo({ className }: { className?: string }) {
  const { name, logo } = useServerInfo();
  const [failed, setFailed] = React.useState(false);
  React.useEffect(() => setFailed(false), [logo]);
  const source =
    logo && !failed ? logo : __STANDALONE__ ? './logo.png' : '/logo.png';
  const builtIn =
    source === '/logo.png' || source === window.location.origin + '/logo.png';
  return (
    <CachedImage
      data-ui="brand-logo"
      src={builtIn ? source + '?v=venaryo-b' : source}
      // eslint-disable-next-line lingui/no-unlocalized-strings -- product name
      alt={name ?? 'Venaryo'}
      onError={() => setFailed(true)}
      className={className}
    />
  );
}
