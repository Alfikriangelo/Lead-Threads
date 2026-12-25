"use client";

import Image from "next/image";
import { useEffect, useRef } from "react";
import { IconSend, IconTarget } from "@/components/app/icons";
import styles from "./HeroShowcase.module.css";

/*
 * Hero product showcase. A real dashboard screenshot sits in a layered 3D
 * stage that tilts toward the pointer, with two floating UI cards that pop
 * forward in Z. Motion stops for reduced-motion visitors and touch devices.
 */
export default function HeroShowcase() {
  const rootRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const root = rootRef.current;
    const stage = stageRef.current;
    if (!root || !stage) return;

    const motionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
    if (motionQuery.matches) return;

    let rx = 0;
    let ry = 0;
    let tx = 0;
    let ty = 0;
    let rafId = 0;

    function paint() {
      rafId = 0;
      rx += (tx - rx) * 0.12;
      ry += (ty - ry) * 0.12;
      stage!.style.setProperty("--rx", rx.toFixed(4));
      stage!.style.setProperty("--ry", ry.toFixed(4));
      if (Math.abs(tx - rx) > 0.002 || Math.abs(ty - ry) > 0.002) {
        rafId = requestAnimationFrame(paint);
      }
    }

    function queue() {
      if (!rafId) rafId = requestAnimationFrame(paint);
    }

    function onMove(event: PointerEvent) {
      if (event.pointerType === "touch") return;
      const rect = root!.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;
      const px = (event.clientX - rect.left) / rect.width - 0.5;
      const py = (event.clientY - rect.top) / rect.height - 0.5;
      tx = Math.max(-1, Math.min(1, px * 2.2));
      ty = Math.max(-1, Math.min(1, py * 2.2));
      queue();
    }

    function onLeave() {
      tx = 0;
      ty = 0;
      queue();
    }

    function onMotionChange() {
      if (motionQuery.matches) {
        tx = 0;
        ty = 0;
        rx = 0;
        ry = 0;
        if (rafId) {
          cancelAnimationFrame(rafId);
          rafId = 0;
        }
        stage!.style.setProperty("--rx", "0");
        stage!.style.setProperty("--ry", "0");
      }
    }

    root.addEventListener("pointermove", onMove, { passive: true });
    root.addEventListener("pointerleave", onLeave);
    motionQuery.addEventListener("change", onMotionChange);

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      root.removeEventListener("pointermove", onMove);
      root.removeEventListener("pointerleave", onLeave);
      motionQuery.removeEventListener("change", onMotionChange);
    };
  }, []);

  return (
    <div ref={rootRef} className={styles.root}>
      <div className={styles.glow} aria-hidden="true" />

      <div ref={stageRef} className={styles.stage}>
        <div className={styles.panel}>
          <Image
            src="/landing/app-dashboard.png"
            alt="Threads Lead Finder dashboard showing total leads, High priority count, pipeline by status, priority mix, and lead categories."
            fill
            unoptimized
            preload
            fetchPriority="high"
            sizes="(max-width: 1023px) 92vw, 660px"
            className={styles.image}
          />
          <span className={styles.shine} aria-hidden="true" />
        </div>

        <div className={`${styles.chip} ${styles.chipScore}`} aria-hidden="true">
          <span className={styles.chipIcon}>
            <IconTarget />
          </span>
          <span>
            <span className={styles.chipLabel}>Lead score</span>
            <span className={styles.chipValue}>92 / 100 · High priority</span>
          </span>
        </div>

        <div className={`${styles.chip} ${styles.chipReply}`} aria-hidden="true">
          <span className={styles.chipIcon}>
            <IconSend />
          </span>
          <span>
            <span className={styles.chipLabel}>Reply draft</span>
            <span className={styles.chipValue}>Ready in seconds</span>
          </span>
        </div>
      </div>
    </div>
  );
}
