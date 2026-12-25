"use client";

import Link from "next/link";
import { useEffect, useRef } from "react";
import type { CSSProperties } from "react";
import BrandMark from "./BrandMark";
import { CONTACT_EMAIL, privacyMailto } from "@/lib/site";
import styles from "./BigFooter.module.css";

const WORD = "threads";

const PRODUCT_LINKS = [
  { label: "How it works", href: "#how-it-works" },
  { label: "Product tour", href: "#product-tour" },
  { label: "Features", href: "#features" },
] as const;

/*
 * Big footer, adapted from Outclass Studio: link columns above an oversized
 * wordmark whose letters rise in one after another when the footer enters view.
 */
export default function BigFooter() {
  const wordRef = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    const word = wordRef.current;
    if (!word) return;
    if (
      window.matchMedia("(prefers-reduced-motion: reduce)").matches ||
      typeof IntersectionObserver === "undefined"
    ) {
      word.classList.add(styles.wordIn);
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          word.classList.add(styles.wordIn);
          observer.disconnect();
        }
      },
      { rootMargin: "0px 0px -12% 0px" },
    );
    observer.observe(word);
    return () => observer.disconnect();
  }, []);

  return (
    <footer className={styles.footer}>
      <div className={styles.top}>
        <div className={styles.brandCol}>
          <Link href="/" className={styles.brand} aria-label="Threads Lead Finder, home">
            <BrandMark className={styles.mark} />
            <span>Threads Lead Finder</span>
          </Link>
          <p className={styles.lead}>
            Turn Threads posts into your next client.
          </p>
          <p className={styles.note}>
            Find people asking for websites, score every lead with AI, and reply
            from one focused workspace.
          </p>
          <a href={privacyMailto} className={styles.link}>
            {CONTACT_EMAIL}
          </a>
        </div>

        <nav aria-label="Product">
          <h3>Product</h3>
          <ul>
            {PRODUCT_LINKS.map((link) => (
              <li key={link.href}>
                <a className={styles.link} href={link.href}>
                  {link.label}
                </a>
              </li>
            ))}
          </ul>
        </nav>

        <nav aria-label="Account and legal">
          <h3>Account</h3>
          <ul>
            <li>
              <Link href="/login" className={styles.link}>
                Open the app
              </Link>
            </li>
            <li>
              <Link href="/privacy-policy" prefetch={false} className={styles.link}>
                Privacy Policy
              </Link>
            </li>
            <li>
              <a className={styles.link} href={privacyMailto}>
                Contact
              </a>
            </li>
          </ul>
        </nav>
      </div>

      <div className={styles.bottom}>
        <p className={styles.legal}>
          <span>&copy; 2026 Threads Lead Finder</span>
          <span>Private by design.</span>
        </p>
        <p ref={wordRef} className={styles.word} aria-label={WORD}>
          {Array.from(WORD).map((letter, index) => (
            <span
              key={`${letter}-${index}`}
              aria-hidden="true"
              style={{ "--i": index } as CSSProperties}
            >
              {letter}
            </span>
          ))}
        </p>
      </div>
    </footer>
  );
}
