import Link from "next/link";
import BrandMark from "@/components/BrandMark";
import ThreadField from "@/components/ThreadField";
import { CONTACT_EMAIL, privacyMailto } from "@/lib/site";
import styles from "./landing.module.css";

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
          <Link href="/policy" className={styles.navLink} prefetch={false}>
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
        </div>
      </main>

      <footer className={styles.footer}>
        <p>&copy; 2026 Threads Lead Finder</p>
        <div className={styles.footerLinks}>
          <a href={privacyMailto}>{CONTACT_EMAIL}</a>
          <Link href="/policy" prefetch={false}>
            Privacy Policy
          </Link>
        </div>
      </footer>
    </div>
  );
}
