import Link from "next/link";
import BrandMark from "@/components/BrandMark";

export default function AuthLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="flex items-center justify-between gap-4 px-5 py-5 sm:px-8">
        <Link
          href="/"
          className="inline-flex items-center gap-2.5 font-display text-[1.02rem] font-medium leading-none tracking-[-0.015em] text-ink"
        >
          <BrandMark className="h-6 w-6 [--mark-accent:#4a3bd0]" />
          <span>Threads Lead Finder</span>
        </Link>
        <Link
          href="/"
          className="inline-flex h-9 items-center rounded-full border border-line-strong bg-surface/70 px-3.5 text-[0.8125rem] font-medium text-ink transition-colors hover:border-accent hover:bg-accent-soft"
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
