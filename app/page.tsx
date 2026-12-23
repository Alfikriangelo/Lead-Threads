import type { Metadata } from "next";
import Link from "next/link";
import BrandMark from "@/components/BrandMark";
import ThreadField from "@/components/ThreadField";
import { CONTACT_EMAIL, privacyMailto } from "@/lib/site";
import styles from "./landing.module.css";

export const metadata: Metadata = {
  alternates: { canonical: "/" },
};

export default function HomePage() {
  return (
    <div className={styles.page} data-page="home">
      <div className={styles.scene}>
        <ThreadField />
      </div>
      <div className={styles.scrim} aria-hidden="true" />

      <header className={styles.header}>
        <Link href="/" className={styles.brand} aria-label="Threads Lead Finder, home">
          <BrandMark className={styles.mark} />
          <span>Threads Lead Finder</span>
        </Link>
        <nav aria-label="Primary">
          <Link href="/privacy-policy" className={styles.navLink} prefetch={false}>
            Privacy Policy
          </Link>
        </nav>
      </header>

      <main className={styles.main}>
        <div className={styles.hero}>
          <h1 className={styles.title} aria-label="Coming soon.">
            <span className={styles.line} aria-hidden="true">
              <span className={styles.lineInner}>Coming</span>
            </span>
            <span className={styles.line} aria-hidden="true">
              <span className={styles.lineInner}>
                soon<span className={styles.dot}>.</span>
              </span>
            </span>
          </h1>
          <p className={styles.lede}>
            A focused workspace for finding website leads on Threads is on its
            way.
          </p>
          <div className={styles.actions}>
            <Link href="/login" className={styles.cta}>
              Open app
              <svg
                className={styles.ctaIcon}
                viewBox="0 0 20 20"
                fill="none"
                aria-hidden="true"
                focusable="false"
              >
                <path
                  d="M4 10h11M11 5.5 15.5 10 11 14.5"
                  stroke="currentColor"
                  strokeWidth="1.7"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </Link>
            <span className={styles.ctaNote}>
              Search, score, and manage leads in one workspace.
            </span>
          </div>
        </div>
      </main>

      <footer className={styles.footer}>
        <p>&copy; 2026 Threads Lead Finder</p>
        <div className={styles.footerLinks}>
          <a href={privacyMailto}>{CONTACT_EMAIL}</a>
          <Link href="/privacy-policy" prefetch={false}>
            Privacy Policy
          </Link>
        </div>
      </footer>
    </div>
  );
}
