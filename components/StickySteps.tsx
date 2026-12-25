"use client";

import { useEffect, useRef } from "react";
import styles from "./StickySteps.module.css";

export type StickyStep = {
  label: string;
  title: string;
  body: string;
  meta: string;
};

type StickyStepsProps = {
  title: string;
  lede: string;
  steps: readonly StickyStep[];
};

/*
 * Sticky steps timeline, adapted from Outclass Studio. The left rail tracks
 * scroll progress while the card nearest the middle of the viewport lights up.
 */
export default function StickySteps({ title, lede, steps }: StickyStepsProps) {
  const rootRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const sectionRoot = root;

    const stepEls = Array.from(
      root.querySelectorAll<HTMLElement>("[data-step]"),
    );
    const dotEls = Array.from(root.querySelectorAll<HTMLElement>("[data-dot]"));
    if (stepEls.length === 0) return;

    let queued = false;
    let rafId = 0;

    function update() {
      queued = false;
      rafId = 0;
      const mid = window.innerHeight * 0.5;
      let active = 0;

      stepEls.forEach((step, index) => {
        const rect = step.getBoundingClientRect();
        if (rect.top + rect.height * 0.5 < mid + rect.height * 0.5) {
          active = index;
        }
      });

      stepEls.forEach((step, index) => {
        step.classList.toggle(styles.stepOn, index === active);
      });
      dotEls.forEach((dot, index) => {
        dot.classList.toggle(styles.dotOn, index === active);
        dot.classList.toggle(styles.dotDone, index < active);
      });

      const first = stepEls[0].getBoundingClientRect();
      const last = stepEls[stepEls.length - 1].getBoundingClientRect();
      const start = first.top + first.height / 2;
      const end = last.top + last.height / 2;
      const fill = end === start ? 0 : Math.max(0, Math.min(1, (mid - start) / (end - start)));
      sectionRoot.style.setProperty("--f", fill.toFixed(4));
    }

    function queue() {
      if (!queued) {
        queued = true;
        rafId = requestAnimationFrame(update);
      }
    }

    window.addEventListener("scroll", queue, { passive: true });
    window.addEventListener("resize", queue);
    update();

    return () => {
      window.removeEventListener("scroll", queue);
      window.removeEventListener("resize", queue);
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, []);

  return (
    <section
      ref={rootRef}
      id="how-it-works"
      className={styles.section}
      aria-labelledby="how-title"
    >
      <div className={styles.wrap}>
        <div className={styles.side}>
          <span className={styles.eyebrow}>How it works</span>
          <h2 id="how-title">{title}</h2>
          <p className={styles.lede}>{lede}</p>

          <div className={styles.track} role="list" aria-label="How it works steps">
            <div className={styles.line} aria-hidden="true">
              <div className={styles.fill} />
            </div>
            {steps.map((step, index) => (
              <div
                key={step.title}
                className={`${styles.dot} ${index === 0 ? styles.dotOn : ""}`}
                role="listitem"
                data-dot
              >
                <b>{String(index + 1).padStart(2, "0")}</b>
                {step.label}
              </div>
            ))}
          </div>
        </div>

        <ol className={styles.steps}>
          {steps.map((step, index) => (
            <li
              key={step.title}
              className={`${styles.step} ${index === 0 ? styles.stepOn : ""}`}
              data-step
            >
              <article className={styles.card}>
                <div className={styles.num} aria-hidden="true">
                  {String(index + 1).padStart(2, "0")}
                </div>
                <h3>{step.title}</h3>
                <p>{step.body}</p>
                <div className={styles.meta}>{step.meta}</div>
              </article>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}
