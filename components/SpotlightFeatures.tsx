"use client";

import { useEffect, useRef } from "react";
import {
  IconClock,
  IconLink,
  IconRefresh,
  IconSend,
  IconSparkles,
  IconTarget,
} from "@/components/app/icons";
import styles from "./SpotlightFeatures.module.css";

const FEATURES = [
  {
    icon: IconTarget,
    title: "One goal. Many smart searches.",
    body: "Write what you want to find. The planner expands it into up to ten bilingual queries, rotates fresh phrasings every 20 minutes, and keeps only matching posts.",
    meta: "Up to 10 query variations · English + Indonesian",
  },
  {
    icon: IconSparkles,
    title: "AI that reads the intent.",
    body: "Every post earns a verdict and four scores: intent, relevance, specificity, and opportunity. You always see why a lead is worth your time.",
    meta: "Clear verdict + four scores · High to Low priority",
  },
  {
    icon: IconRefresh,
    title: "It learns what you call a good lead.",
    body: "Mark analyses as Relevant or Not relevant. The profile rebuilds on schedule, and Retrain now applies your latest taste right away.",
    meta: "Relevant / Not relevant labels · Retrain now",
  },
  {
    icon: IconClock,
    title: "Your search runs every 20 minutes.",
    body: "Set a goal and schedule. It runs every 20 minutes with fresh phrasings, saves new relevant leads, and auto-replies only to High priority posts scoring 75 or more, within your per-run limit.",
    meta: "Score 75+ only · Manual approval or auto-send",
  },
  {
    icon: IconSend,
    title: "A reply worth sending, ready in seconds.",
    body: "Get a draft that matches the post’s language and includes your portfolio link once. Edit it, copy it, or send it from your connected Threads account.",
    meta: "Post language matched · 500 character limit",
  },
  {
    icon: IconLink,
    title: "Works with your sources.",
    body: "Search live Threads posts with your goal, or paste a post you found yourself. Every result keeps a clear origin badge so you know where it came from.",
    meta: "Live Threads search · Manual paste",
  },
] as const;

/*
 * Spotlight grid, adapted from Outclass Studio: one pointer light crosses every
 * card border and surface as a single continuous glow.
 */
export default function SpotlightFeatures() {
  const gridRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const grid = gridRef.current;
    if (!grid) return;
    const cards = Array.from(
      grid.querySelectorAll<HTMLElement>("[data-spot-card]"),
    );
    if (cards.length === 0) return;

    let px = 0;
    let py = 0;
    let rafId = 0;

    function paint() {
      rafId = 0;
      for (const card of cards) {
        const rect = card.getBoundingClientRect();
        card.style.setProperty("--x", `${px - rect.left}px`);
        card.style.setProperty("--y", `${py - rect.top}px`);
      }
    }

    function onMove(event: PointerEvent) {
      px = event.clientX;
      py = event.clientY;
      if (!rafId) rafId = requestAnimationFrame(paint);
      grid!.classList.add(styles.lit);
    }

    function onLeave() {
      grid!.classList.remove(styles.lit);
    }

    window.addEventListener("pointermove", onMove, { passive: true });
    document.documentElement.addEventListener("pointerleave", onLeave);

    const rect = grid.getBoundingClientRect();
    px = rect.left + rect.width * 0.3;
    py = rect.top + rect.height * 0.25;
    paint();

    return () => {
      window.removeEventListener("pointermove", onMove);
      document.documentElement.removeEventListener("pointerleave", onLeave);
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, []);

  return (
    <section
      id="features"
      className={styles.section}
      aria-labelledby="features-title"
    >
      <div className={styles.container}>
        <div className={styles.head}>
          <span className={styles.eyebrow}>Features</span>
          <h2 id="features-title" className={styles.title}>
            Everything you need to catch the moment.
          </h2>
          <p className={styles.lede}>
            A focused toolkit for finding, understanding, and answering the
            people who are ready to talk.
          </p>
        </div>

        <div ref={gridRef} className={styles.grid}>
          {FEATURES.map((feature) => {
            const Icon = feature.icon;
            return (
              <article
                key={feature.title}
                className={styles.card}
                data-spot-card
              >
                <div className={styles.icon} aria-hidden="true">
                  <Icon />
                </div>
                <h3>{feature.title}</h3>
                <p className={styles.body}>{feature.body}</p>
                <p className={styles.meta}>{feature.meta}</p>
              </article>
            );
          })}
        </div>
      </div>
    </section>
  );
}
