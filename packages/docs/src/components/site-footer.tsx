import Link from 'next/link';

export function SiteFooter() {
  return (
    <footer className="border-t border-fd-border">
      <div className="mx-auto w-full max-w-5xl px-5 py-8 text-sm text-fd-muted-foreground sm:px-8">
        <p>
          Venaryo is an independent fork of{' '}
          <a
            href="https://github.com/Viren070/AIOStreams"
            className="underline underline-offset-4"
          >
            AIOStreams by Viren070 and contributors
          </a>
          .
        </p>
        <nav
          aria-label="Project information"
          className="mt-3 flex flex-wrap gap-x-5 gap-y-3"
        >
          <Link href="/credits" className="hover:underline">
            Credits and license
          </Link>
          <Link href="/privacy" className="hover:underline">
            Privacy
          </Link>
          <Link href="/troubleshooting" className="hover:underline">
            Support
          </Link>
          <a
            href="https://github.com/isyuricunha/Venaryo"
            className="hover:underline"
          >
            Venaryo on GitHub
          </a>
        </nav>
      </div>
    </footer>
  );
}
