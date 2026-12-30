import Link from 'next/link';
import type { Metadata } from 'next';
import { localizedAlternates, canonical, sharedOpenGraph } from '@/lib/site';

export const metadata: Metadata = {
  title: 'Privacy',
  description:
    'What to share with a server operator or a public support forum.',
  alternates: localizedAlternates('/privacy', 'en'),
  openGraph: { ...sharedOpenGraph, url: canonical('/privacy') },
};

export default function Page() {
  return (
    <main className="mx-auto w-full max-w-3xl flex-1 px-5 py-14 sm:px-8">
      <h1 className="mb-6 text-4xl font-semibold tracking-tight">Privacy</h1>
      <article className="prose max-w-none">
        <p>
          You can read this documentation without signing in. GitHub hosts it on
          Pages;{' '}
          <a href="https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement">
            GitHub's privacy statement
          </a>{' '}
          covers its service.
        </p>
        <p>
          Your Venaryo instance is separate. Its operator controls account data,
          profiles, watch history, logs and retention. Ask the operator directly
          about access or deletion. The documentation project cannot reset an
          account on someone else's server.
        </p>
        <p>
          When reporting a problem, never include an invite, password, private
          manifest, signed media URL or full database. See{' '}
          <Link href="/troubleshooting">what to include in a report</Link>.
        </p>
      </article>
    </main>
  );
}
