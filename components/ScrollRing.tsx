"use client";

import { useEffect, useRef } from "react";
import styles from "./ScrollRing.module.css";

/*
 * Scroll progress ring, adapted from Outclass Studio: fills with page scroll,
 * prints the percentage, and turns into a back-to-top button near the end.
 */
export default function ScrollRing() {
  const ringRef = useRef<HTMLButtonElement>(null);
  const pctRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const ring = ringRef.current;
    const pct = pctRef.current;
    if (!ring || !pct) return;

    let queued = false;
    let rafId = 0;

    function update() {
      queued = false;
      rafId = 0;
      const max =
        document.documentElement.scrollHeight - window.innerHeight;
      const progress =
        max > 0 ? Math.max(0, Math.min(1, window.scrollY / max)) : 0;
      ring!.style.setProperty("--p", progress.toFixed(4));
      pct!.textContent = `${Math.round(progress * 100)}%`;
      ring!.classList.toggle(styles.visible, progress > 0.004);
      ring!.classList.toggle(styles.end, progress > 0.985);
    }

    function queue() {
      if (!queued) {
        queued = true;
        rafId = requestAnimationFrame(update);
      }
    }

    const onClick = () => {
      window.scrollTo({
        top: 0,
        behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
          ? "auto"
          : "smooth",
      });
    };

    ring.addEventListener("click", onClick);
    window.addEventListener("scroll", queue, { passive: true });
    window.addEventListener("resize", queue);
    update();

    return () => {
      ring.removeEventListener("click", onClick);
      window.removeEventListener("scroll", queue);
      window.removeEventListener("resize", queue);
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, []);

  return (
    <button
      ref={ringRef}
      type="button"
      className={styles.ring}
      aria-label="Page scroll progress, back to top"
    >
      <svg viewBox="0 0 36 36" aria-hidden="true">
        <defs>
          <linearGradient id="scroll-ring-grad" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#a596ff" />
            <stop offset="1" stopColor="#7d8fff" />
          </linearGradient>
        </defs>
        <circle
          className={styles.bg}
          cx="18"
          cy="18"
          r="15.915"
          pathLength="100"
        />
        <circle
          className={styles.bar}
          cx="18"
          cy="18"
          r="15.915"
          pathLength="100"
        />
      </svg>
      <span ref={pctRef} className={styles.pct} aria-hidden="true">
        0%
      </span>
      <svg
        className={styles.up}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M12 19V5M5 12l7-7 7 7" />
      </svg>
    </button>
  );
}
