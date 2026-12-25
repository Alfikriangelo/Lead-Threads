"use client";

import Link from "next/link";
import { useEffect, useRef } from "react";
import BrandMark from "./BrandMark";
import styles from "./SiteNav.module.css";

/*
 * Morphing pill nav, adapted from Outclass Studio. Two spring-driven edges
 * clip one highlight layer, so the pill stretches and settles between links.
 */

const NAV_LINKS = [
  { label: "How it works", href: "#how-it-works", route: false },
  { label: "Product tour", href: "#product-tour", route: false },
  { label: "Features", href: "#features", route: false },
  { label: "Privacy", href: "/privacy-policy", route: true },
] as const;

export default function SiteNav() {
  const navRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const pillRef = useRef<HTMLLIElement>(null);

  useEffect(() => {
    const nav = navRef.current;
    const list = listRef.current;
    const pill = pillRef.current;
    if (!nav || !list || !pill) return;

    const links = Array.from(list.querySelectorAll<HTMLAnchorElement>("a"));
    if (links.length === 0) return;

    const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let active = list.querySelector<HTMLAnchorElement>("[aria-current]") ?? links[0];
    let target = active;
    let L = 0;
    let R = 0;
    let vL = 0;
    let vR = 0;
    let kL = 160;
    let kR = 160;
    let cL = 16;
    let cR = 16;
    let tL = 0;
    let tR = 0;
    let last: number | null = null;
    let running = false;
    let first = true;
    let rafId = 0;
    let disposed = false;

    const measure = (link: HTMLAnchorElement) => ({
      l: link.offsetLeft,
      r: link.offsetLeft + link.offsetWidth,
    });

    function paint() {
      if (disposed) return;
      pill!.style.clipPath = `inset(0 ${Math.max(0, list!.offsetWidth - R).toFixed(1)}px 0 ${Math.max(0, L).toFixed(1)}px round 99px)`;
    }

    function step(now: number) {
      rafId = 0;
      if (disposed) return;
      const dt = last === null ? 1 / 60 : Math.min((now - last) / 1000, 1 / 30);
      last = now;
      vL += (kL * (tL - L) - cL * vL) * dt;
      L += vL * dt;
      vR += (kR * (tR - R) - cR * vR) * dt;
      R += vR * dt;
      if (R < L + 4) R = L + 4;
      paint();
      if (
        Math.abs(tL - L) + Math.abs(tR - R) + Math.abs(vL) + Math.abs(vR) >
        0.05
      ) {
        rafId = requestAnimationFrame(step);
      } else {
        L = tL;
        R = tR;
        paint();
        running = false;
      }
    }

    function aim(link: HTMLAnchorElement) {
      const next = measure(link);
      const right = next.l >= tL;
      tL = next.l;
      tR = next.r;
      target = link;
      const lead = { k: 330, c: 21 };
      const trail = { k: 120, c: 14 };
      kR = right ? lead.k : trail.k;
      cR = right ? lead.c : trail.c;
      kL = right ? trail.k : lead.k;
      cL = right ? trail.c : lead.c;
      if (calm) {
        L = tL;
        R = tR;
        paint();
        return;
      }
      if (!running) {
        running = true;
        last = null;
        rafId = requestAnimationFrame(step);
      }
    }

    const cleanups: Array<() => void> = [];

    links.forEach((link) => {
      const onEnter = () => aim(link);
      const onFocus = () => aim(link);
      const onClick = () => {
        links.forEach((item) => item.removeAttribute("aria-current"));
        link.setAttribute("aria-current", "location");
        active = link;
      };
      link.addEventListener("pointerenter", onEnter);
      link.addEventListener("focus", onFocus);
      link.addEventListener("click", onClick);
      cleanups.push(() => {
        link.removeEventListener("pointerenter", onEnter);
        link.removeEventListener("focus", onFocus);
        link.removeEventListener("click", onClick);
      });
    });

    const onListLeave = () => aim(active);
    const onListFocusOut = (event: FocusEvent) => {
      if (!list.contains(event.relatedTarget as Node | null)) aim(active);
    };
    list.addEventListener("pointerleave", onListLeave);
    list.addEventListener("focusout", onListFocusOut);

    const onResize = () => {
      const next = measure(target);
      L = tL = next.l;
      R = tR = next.r;
      paint();
    };
    window.addEventListener("resize", onResize);

    function init() {
      if (disposed || !first) return;
      first = false;
      const next = measure(active);
      L = next.l;
      R = next.l;
      tL = next.l;
      tR = next.r;
      paint();
      aim(active);
    }

    if (document.fonts?.ready) {
      document.fonts.ready.then(init).catch(() => undefined);
    }
    const timer = window.setTimeout(init, 400);

    return () => {
      disposed = true;
      window.clearTimeout(timer);
      if (rafId) cancelAnimationFrame(rafId);
      cleanups.forEach((cleanup) => cleanup());
      list.removeEventListener("pointerleave", onListLeave);
      list.removeEventListener("focusout", onListFocusOut);
      window.removeEventListener("resize", onResize);
    };
  }, []);

  return (
    <header className={styles.header}>
      <nav ref={navRef} className={styles.nav} aria-label="Primary">
        <Link href="/" className={styles.logo} aria-label="Threads Lead Finder, home">
          <BrandMark className={styles.mark} />
          <span className={styles.logoText}>Threads Lead Finder</span>
        </Link>

        <ul ref={listRef} className={styles.links}>
          <li ref={pillRef} className={styles.pill} aria-hidden="true" />
          {NAV_LINKS.map((link) => (
            <li key={link.href}>
              {link.route ? (
                <Link href={link.href} prefetch={false}>
                  {link.label}
                </Link>
              ) : (
                <a href={link.href}>{link.label}</a>
              )}
            </li>
          ))}
        </ul>

        <Link href="/login" className={styles.cta}>
          Open the app
        </Link>
      </nav>
    </header>
  );
}
