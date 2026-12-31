import Link from "next/link";
import BrandMark from "@/components/BrandMark";

export default function AuthLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="flex items-center justify-between gap-3 px-4 py-4 sm:gap-4 sm:px-8 sm:py-5">
        <Link
          href="/"
          className="inline-flex min-w-0 items-center gap-2 font-display text-sm font-medium leading-none tracking-[-0.015em] text-ink sm:gap-2.5 sm:text-[1.02rem]"
        >
          <BrandMark className="h-5 w-5 shrink-0 [--mark-accent:#4a3bd0] sm:h-6 sm:w-6" />
          <span className="truncate">Threads Lead Finder</span>
        </Link>
        <Link
          href="/"
          className="inline-flex min-h-11 shrink-0 items-center rounded-control border border-line-strong bg-surface px-3 text-xs font-medium text-ink transition-colors hover:border-accent hover:bg-accent-soft sm:min-h-9 sm:px-3.5 sm:text-[0.8125rem]"
        >
          Back to home
        </Link>
      </header>

      <main className="flex flex-1 items-center justify-center px-4 py-8 sm:px-8 sm:py-10">
        {children}
      </main>

      <footer className="flex flex-wrap items-center justify-between gap-2 px-5 py-5 text-xs text-muted sm:px-8">
        <p>&copy; 2026 Threads Lead Finder</p>
        <Link
          href="/privacy-policy"
          className="underline decoration-line-strong underline-offset-4 transition-colors hover:text-ink"
        >
          Privacy Policy
        </Link>
      </footer>
    </div>
  );
}
