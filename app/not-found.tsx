import type { Metadata } from "next";
import Link from "next/link";
import BrandMark from "@/components/BrandMark";

// Styles for this page live in app/globals.css under the .nf- prefix. Keeping
// them out of a CSS Module avoids a separate not-found CSS chunk that Next.js
// would preload (unused) on every other route.

export const metadata: Metadata = {
  title: { absolute: "Page not found | Threads Lead Finder" },
  description: "The page you were looking for does not exist or has moved.",
  robots: { index: false, follow: true },
};

export default function NotFound() {
  return (
    <div className="nf-page" data-page="home">
      <header className="nf-header">
        <Link
          href="/"
          className="nf-brand"
          aria-label="Threads Lead Finder, home"
          prefetch={false}
        >
          <BrandMark className="nf-mark" />
          <span>Threads Lead Finder</span>
        </Link>
        <Link href="/privacy-policy" className="nf-navLink" prefetch={false}>
          Privacy Policy
        </Link>
      </header>

      <main className="nf-main">
        <p className="nf-code">404</p>
        <h1 className="nf-title">This thread ends here.</h1>
        <p className="nf-body">
          The page you were looking for does not exist or has moved.
        </p>
        <div className="nf-actions">
          <Link href="/" className="nf-primary" prefetch={false}>
            Back to home
          </Link>
          <Link href="/privacy-policy" className="nf-secondary" prefetch={false}>
            Read the Privacy Policy
          </Link>
        </div>
      </main>

      <footer className="nf-footer">
        <p>&copy; 2026 Threads Lead Finder</p>
      </footer>
    </div>
  );
}
