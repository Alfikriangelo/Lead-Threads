"use client";

import Image from "next/image";
import { useEffect, useRef, useState } from "react";
import type { CSSProperties, KeyboardEvent } from "react";
import { IconArrowLeft, IconArrowRight } from "@/components/app/icons";
import styles from "./ProductTour.module.css";

const TOUR_STEPS = [
  {
    id: "dashboard",
    label: "Dashboard",
    image: "/landing/app-dashboard.png",
    alt: "Dashboard showing total leads, High priority count, pipeline by status, and priority mix.",
    title: "Your pipeline at a glance.",
    body: "See total leads, High priority opportunities, and every status from New to Converted. Quick search and recent leads keep the next step close.",
  },
  {
    id: "search-plan",
    label: "Search plan",
    image: "/landing/app-search-plan.png",
    alt: "Search history page showing a saved search plan, query list, result filters, and matching posts.",
    title: "One goal becomes a clear search plan.",
    body: "Every search turns your goal into focused bilingual queries, keeps the post language, and stores the plan with its results so you can revisit it later.",
  },
  {
    id: "leads",
    label: "Leads",
    image: "/landing/app-leads.png",
    alt: "Leads page with filters for status, priority, category, and source above a list of saved leads.",
    title: "Every match, organized for follow-up.",
    body: "Browse saved leads with status, priority, category, source, and notes. Filter the list to focus on the posts that deserve a reply today.",
  },
  {
    id: "lead-detail",
    label: "Lead detail",
    image: "/landing/app-lead-detail.png",
    alt: "Lead detail page showing the original post beside pipeline status and reply draft controls.",
    title: "The full post and next step together.",
    body: "Read the original post beside its pipeline status, notes, and reply drafts. Update the lead or open the source post without losing context.",
  },
  {
    id: "ai-analysis",
    label: "AI analysis",
    image: "/landing/app-lead-analysis.png",
    alt: "Lead analysis with a lead score, intent, relevance, specificity, and opportunity scores, plus a generated reply draft.",
    title: "See why a lead scored before you reply.",
    body: "Intent, relevance, specificity, and opportunity add up to a clear score and priority. Edit the suggested draft, copy it, or send it from your connected Threads account.",
  },
  {
    id: "settings",
    label: "Settings",
    image: "/landing/app-settings.png",
    alt: "Settings page with profile details, data sources, AI analysis summary, and feedback learning controls.",
    title: "Tune sources, analysis, and feedback.",
    body: "Manage your profile, review connected sources and analysis details, and retrain the profile from your Relevant and Not relevant feedback.",
  },
] as const;

const AUTOPLAY_MS = 6500;

/*
 * Thumbnail carousel, adapted from Outclass Studio: a full-width screenshot
 * stage, a sliding thumbnail frame with a progress line, and deliberate
 * controls that pause on hover or focus.
 */
export default function ProductTour() {
  const [active, setActive] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(false);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const apply = () => setReducedMotion(media.matches);
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, []);

  const total = TOUR_STEPS.length;
  const step = TOUR_STEPS[active];
  const autoPaused = !playing || reducedMotion || hovered || focused;

  const goTo = (index: number) => {
    setActive(((index % total) + total) % total);
  };

  const selectAndFocus = (index: number) => {
    const next = ((index % total) + total) % total;
    setActive(next);
    tabRefs.current[next]?.focus();
  };

  const handleTabKeyDown = (
    event: KeyboardEvent<HTMLDivElement>,
    index: number,
  ) => {
    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      event.preventDefault();
      selectAndFocus(index + 1);
    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      event.preventDefault();
      selectAndFocus(index - 1);
    } else if (event.key === "Home") {
      event.preventDefault();
      selectAndFocus(0);
    } else if (event.key === "End") {
      event.preventDefault();
      selectAndFocus(total - 1);
    }
  };

  return (
    <section
      id="product-tour"
      className={styles.section}
      aria-labelledby="product-tour-title"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocusCapture={() => setFocused(true)}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setFocused(false);
        }
      }}
    >
      <div className={styles.container}>
        <div className={styles.head}>
          <span className={styles.eyebrow}>Product tour</span>
          <h2 id="product-tour-title" className={styles.title}>
            A look inside the workspace.
          </h2>
          <p className={styles.lede}>
            Six views show how a goal becomes a scored lead and a ready-to-send
            reply. Use the thumbnails or arrows to move through the tour.
          </p>
        </div>

        <div
          className={styles.carousel}
          role="region"
          aria-roledescription="carousel"
          aria-label="Product screenshots"
        >
          <div className={styles.main}>
            {TOUR_STEPS.map((item, index) => {
              const selected = index === active;
              return (
                <figure
                  key={item.id}
                  id={`product-tour-panel-${item.id}`}
                  className={`${styles.slide} ${selected ? styles.slideActive : ""}`}
                  role="tabpanel"
                  aria-hidden={!selected}
                  aria-labelledby={`tour-tab-${item.id}`}
                >
                  <Image
                    src={item.image}
                    alt={item.alt}
                    fill
                    unoptimized
                    preload={index === 0}
                    sizes="(max-width: 700px) 94vw, (max-width: 1320px) 90vw, 1200px"
                    className={styles.image}
                  />
                </figure>
              );
            })}

            <div className={styles.slideCap} aria-hidden="true">
              <span className={styles.slideLabel}>{step.label}</span>
              <span className={styles.count}>
                {String(active + 1).padStart(2, "0")} /{" "}
                {String(total).padStart(2, "0")}
              </span>
            </div>

            <button
              type="button"
              className={`${styles.arrow} ${styles.arrowPrev}`}
              onClick={() => goTo(active - 1)}
              aria-label="Previous tour step"
            >
              <IconArrowLeft />
            </button>
            <button
              type="button"
              className={`${styles.arrow} ${styles.arrowNext}`}
              onClick={() => goTo(active + 1)}
              aria-label="Next tour step"
            >
              <IconArrowRight />
            </button>
          </div>

          <div
            className={styles.strip}
            role="tablist"
            aria-label="Product tour steps"
            aria-orientation="horizontal"
            style={{ "--i": active } as CSSProperties}
            onKeyDown={(event) => handleTabKeyDown(event, active)}
          >
            {TOUR_STEPS.map((item, index) => {
              const selected = index === active;
              return (
                <button
                  key={item.id}
                  ref={(node) => {
                    tabRefs.current[index] = node;
                  }}
                  type="button"
                  role="tab"
                  id={`tour-tab-${item.id}`}
                  aria-selected={selected}
                  aria-controls={`product-tour-panel-${item.id}`}
                  aria-label={`${index + 1}. ${item.label}`}
                  tabIndex={selected ? 0 : -1}
                  className={`${styles.thumb} ${selected ? styles.thumbActive : ""}`}
                  onClick={() => setActive(index)}
                >
                  <Image
                    src={item.image}
                    alt=""
                    fill
                    unoptimized
                    sizes="(max-width: 600px) 30vw, 180px"
                    className={styles.thumbImage}
                  />
                </button>
              );
            })}
            <span className={styles.frame} aria-hidden="true">
              <span
                key={`progress-${step.id}`}
                className={styles.progress}
                style={{
                  animationDuration: `${AUTOPLAY_MS}ms`,
                  animationPlayState: autoPaused ? "paused" : "running",
                }}
                onAnimationEnd={() => {
                  if (!autoPaused) goTo(active + 1);
                }}
              />
            </span>
          </div>

          <div className={styles.caption}>
            <div className={styles.captionText} key={`caption-${step.id}`}>
              <h3 className={styles.captionTitle}>{step.title}</h3>
              <p className={styles.captionBody}>{step.body}</p>
            </div>
            <div className={styles.controls}>
              <button
                type="button"
                className={styles.autoplayButton}
                onClick={() => {
                  if (playing) {
                    setPlaying(false);
                    return;
                  }
                  setPlaying(true);
                  setHovered(false);
                  setFocused(false);
                }}
                aria-label={
                  playing ? "Pause automatic tour" : "Play automatic tour"
                }
              >
                {playing ? "Pause" : "Play"}
              </button>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
