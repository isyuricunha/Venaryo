import Link from 'next/link';
import type { Metadata } from 'next';
import { localizedAlternates, canonical, sharedOpenGraph } from '@/lib/site';

export const metadata: Metadata = {
  title: 'License and use',
  description:
    'Where to find Venaryo’s license and the terms for a private instance.',
  alternates: localizedAlternates('/terms', 'en'),
  openGraph: { ...sharedOpenGraph, url: canonical('/terms') },
};

export default function Page() {
  return (
    <main className="mx-auto w-full max-w-3xl flex-1 px-5 py-14 sm:px-8">
      <h1 className="mb-6 text-4xl font-semibold tracking-tight">
        License and use
      </h1>
      <article className="prose max-w-none">
        <p>
          Venaryo is open-source software under the{' '}
          <a href="https://github.com/isyuricunha/Venaryo/blob/Venaryo/LICENSE">
            GNU Affero General Public License v3.0 only
          </a>
          . The original AIOStreams project and the third-party components used
          here are recognized in <Link href="/credits">project credits</Link>.
        </p>
        <p>
          These guides do not grant access to a media catalog or account. Use
          only sources you have permission to access, in accordance with their
          terms. Contact your server operator if you have questions about access
          to that installation.
        </p>
      </article>
    </main>
  );
}
