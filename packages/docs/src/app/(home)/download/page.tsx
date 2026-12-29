import type { Metadata } from 'next';
import { DownloadPicker } from '@/components/download-picker';
import { ALL_RELEASES, buildDownloads } from '@/lib/downloads';
import snapshot from '@/lib/releases.generated.json';
import { canonical, sharedOpenGraph } from '@/lib/site';

export const metadata: Metadata = {
  title: 'Download Venaryo',
  description:
    'Stable Venaryo packages for Windows, macOS, Linux, Android, Android TV, LG webOS, Samsung Tizen, and Roku.',
  alternates: { canonical: canonical('/download') },
  openGraph: { ...sharedOpenGraph, url: canonical('/download') },
};

export default function DownloadPage() {
  return (
    <div
      id="download-page"
      className="mx-auto w-full min-w-0 max-w-5xl flex-1 px-5 py-14 sm:px-8 sm:py-20"
    >
      <header className="max-w-3xl">
        <p className="mb-3 text-sm font-medium tracking-wide text-fd-muted-foreground">
          VENARYO / APPS
        </p>
        <h1 className="text-4xl font-semibold tracking-tight sm:text-5xl">
          Download Venaryo
        </h1>
        <p className="mt-4 text-lg leading-relaxed text-fd-muted-foreground">
          Watch on the device you already use. Install a native Venaryo app or
          open the web player address provided by your server operator.
        </p>
        <p className="mt-3 text-sm leading-relaxed text-fd-muted-foreground">
          Each version below comes from the published stable release recorded
          when these docs were built. Check{' '}
          <a
            href={ALL_RELEASES}
            className="font-medium underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4"
          >
            GitHub Releases
          </a>{' '}
          for newer builds. TV packages are developer installations, not store
          listings.
        </p>
      </header>
      <DownloadPicker options={buildDownloads(snapshot)} />
      <section className="mt-8 border-t border-fd-border pt-6">
        <h2 className="text-lg font-semibold">Keep your app up to date</h2>
        <p className="mt-2 text-sm leading-relaxed text-fd-muted-foreground">
          Desktop and mobile Android installers use independent stable update
          feeds. The dedicated Android TV edition checks the grouped TV release
          channel. For LG, Samsung or Roku, install a newer compatible TV
          package manually. Server, Desktop, mobile Android and grouped TV
          versions are independent.
        </p>
        <p className="mt-3 text-sm">
          <a
            className="font-medium underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4"
            href={ALL_RELEASES}
          >
            Browse published release history
          </a>
        </p>
      </section>
    </div>
  );
}
