"use client";

import { useEffect, useRef } from "react";
import styles from "./HeroPaths.module.css";

/*
 * Background Paths. MIT, from kokonutui
 * (components/kokonutui/background-paths.tsx), Copyright (c) 2025 kokonutUI.
 * Adapted for Threads Lead Finder on top of the Outclass Studio component.
 */

const SAMPLES = 64;
const OVERSCAN = 0.06;
const DRAW_MS = 1400;
const STAGGER = 40;
const PART_R = 150;
const PART_PUSH = 56;

const LAYERS = [
  { width: 1, opacity: 0.16, phase: 0.6, pace: 0.7, part: 0.45 },
  { width: 1.25, opacity: 0.26, phase: 0.3, pace: 0.85, part: 0.75 },
  { width: 1.5, opacity: 0.4, phase: 0, pace: 1, part: 1 },
] as const;

type Layer = (typeof LAYERS)[number];

type Shape = {
  count: number;
  spread: number;
  slope: number;
  interactive: boolean;
};

type FieldState = {
  width: number;
  height: number;
  time: number;
  drawn: number[];
  pointer: { x: number; y: number; amount: number; on: boolean };
};

const easeOut = (t: number) => 1 - Math.pow(1 - t, 3);

function lineY(
  s: number,
  u: number,
  layer: Layer,
  state: FieldState,
  shape: Shape,
  band: number,
) {
  const t = state.time * layer.pace;
  const x = u * state.width;
  const center =
    state.height * 0.5 +
    shape.slope * (x - state.width / 2) +
    band *
      0.1 *
      Math.sin(Math.PI * 2 * (0.75 * u + 0.1) + layer.phase + t * 0.35);
  const turn = 0.22 + 0.09 * Math.sin(t * 0.21 + layer.phase);
  const breathe = 0.3 * Math.sin(t * 0.5 + s * 4 + layer.phase);
  const twist = Math.cos(
    Math.PI * (u - turn) + s * (0.6 + breathe) + layer.phase,
  );
  return center + s * shape.spread * band * twist;
}

function part(x: number, y: number, state: FieldState, strength: number) {
  const pointer = state.pointer;
  if (pointer.amount < 0.001) return y;
  const dx = x - pointer.x;
  const dy = y - pointer.y;
  const fall = Math.exp(-(dx * dx + dy * dy) / (PART_R * PART_R));
  return (
    y +
    (dy / (Math.abs(dy) + 24)) * fall * PART_PUSH * strength * pointer.amount
  );
}

function drawLines(
  ctx: CanvasRenderingContext2D,
  state: FieldState,
  shape: Shape,
  color: string,
) {
  const w = state.width;
  const h = state.height;
  ctx.clearRect(0, 0, w, h);
  ctx.strokeStyle = color;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  const band = Math.min(h, w * 1.1);
  const per = Math.max(1, Math.round(shape.count / LAYERS.length));
  const xs = new Float32Array(SAMPLES + 1);
  const ys = new Float32Array(SAMPLES + 1);

  LAYERS.forEach((layer, layerIndex) => {
    ctx.lineWidth = layer.width;
    for (let i = 0; i < per; i++) {
      const d = state.drawn[layerIndex * per + i] ?? 1;
      if (d <= 0) continue;
      const s = per === 1 ? 0 : i / (per - 1) - 0.5;
      const last = Math.max(1, Math.ceil(SAMPLES * d));
      for (let k = 0; k <= last; k++) {
        const u = -OVERSCAN + (k / SAMPLES) * (1 + OVERSCAN * 2);
        const x = u * w;
        const y = lineY(s, u, layer, state, shape, band);
        xs[k] = x;
        ys[k] = shape.interactive ? part(x, y, state, layer.part) : y;
      }
      ctx.globalAlpha = layer.opacity * (0.45 + 0.55 * (1 - Math.abs(s) * 2));
      ctx.beginPath();
      ctx.moveTo(xs[0], ys[0]);
      for (let j = 1; j < last; j++) {
        ctx.quadraticCurveTo(xs[j], ys[j], (xs[j] + xs[j + 1]) / 2, (ys[j] + ys[j + 1]) / 2);
      }
      ctx.lineTo(xs[last], ys[last]);
      ctx.stroke();
    }
  });
  ctx.globalAlpha = 1;
}

export default function HeroPaths() {
  const hostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const host = hostRef.current;
    const canvas = canvasRef.current;
    if (!host || !canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const reduce = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    const count = Number(host.dataset.count) || 42;
    const speed = host.dataset.speed == null ? 1 : Number(host.dataset.speed);
    const spread = Number(host.dataset.spread) || 1;
    const angle = host.dataset.angle == null ? -8 : Number(host.dataset.angle);
    const shape: Shape = {
      count,
      spread,
      slope: Math.tan((angle * Math.PI) / 180),
      interactive: host.dataset.interactive !== "false" && !reduce,
    };

    const per = Math.max(1, Math.round(count / LAYERS.length));
    const total = per * LAYERS.length;
    const state: FieldState = {
      width: 0,
      height: 0,
      time: 40,
      drawn: new Array<number>(total).fill(reduce ? 1 : 0),
      pointer: { x: 0, y: 0, amount: 0, on: false },
    };

    let color = getComputedStyle(canvas).color;
    let colorAt = 0;
    let start = 0;
    let last = 0;
    let rafId = 0;
    let onScreen = true;
    let visible = true;
    let disposed = false;

    function paint() {
      drawLines(ctx!, state, shape, color);
    }

    function resize() {
      const rect = canvas!.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      state.width = rect.width;
      state.height = rect.height;
      canvas!.width = Math.round(rect.width * dpr);
      canvas!.height = Math.round(rect.height * dpr);
      ctx!.setTransform(dpr, 0, 0, dpr, 0, 0);
      paint();
    }

    function loop(now: number) {
      rafId = 0;
      if (disposed) return;
      if (!start) {
        start = now;
        last = now;
      }
      const dt = Math.min((now - last) / 1000, 0.05);
      last = now;
      state.time += dt * speed;
      const elapsed = now - start;

      for (let i = 0; i < state.drawn.length; i++) {
        if (state.drawn[i] < 1) {
          const local = (elapsed - (i % per) * STAGGER) / DRAW_MS;
          state.drawn[i] = easeOut(Math.min(Math.max(local, 0), 1));
        }
      }

      if (now - colorAt > 500) {
        colorAt = now;
        color = getComputedStyle(canvas!).color;
      }

      const pointer = state.pointer;
      pointer.amount += ((pointer.on ? 1 : 0) - pointer.amount) * 0.08;
      paint();

      const settling =
        state.drawn.some((d) => d < 1) ||
        (pointer.amount > 0.001 && !pointer.on) ||
        pointer.on;
      if (visible && (speed > 0 || settling)) {
        rafId = requestAnimationFrame(loop);
      }
    }

    function play() {
      if (!rafId && visible && !reduce && !disposed) {
        last = performance.now();
        rafId = requestAnimationFrame(loop);
      }
    }

    function onPointerMove(event: PointerEvent) {
      if (event.pointerType !== "mouse" || !shape.interactive) return;
      const rect = canvas!.getBoundingClientRect();
      const x = event.clientX - rect.left;
      const y = event.clientY - rect.top;
      if (x < 0 || y < 0 || x > rect.width || y > rect.height) {
        state.pointer.on = false;
        return;
      }
      state.pointer.x = x;
      state.pointer.y = y;
      state.pointer.on = true;
      play();
    }

    function onPointerLeave() {
      state.pointer.on = false;
      play();
    }

    function onVisibilityChange() {
      visible = onScreen && !document.hidden;
      if (visible) play();
    }

    const resizeObserver = new ResizeObserver(resize);
    resizeObserver.observe(canvas);
    const intersectionObserver = new IntersectionObserver((entries) => {
      onScreen = entries[0]?.isIntersecting ?? true;
      visible = onScreen && !document.hidden;
      if (visible) play();
    });
    intersectionObserver.observe(host);

    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("pointermove", onPointerMove, { passive: true });
    window.addEventListener("blur", onPointerLeave);
    document.documentElement.addEventListener("pointerleave", onPointerLeave);

    resize();
    canvas.style.opacity = "1";
    play();

    return () => {
      disposed = true;
      if (rafId) cancelAnimationFrame(rafId);
      resizeObserver.disconnect();
      intersectionObserver.disconnect();
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("blur", onPointerLeave);
      document.documentElement.removeEventListener(
        "pointerleave",
        onPointerLeave,
      );
    };
  }, []);

  return (
    <div
      ref={hostRef}
      className={styles.host}
      data-count="42"
      data-spread="1"
      data-angle="-8"
      data-speed="1"
      data-interactive="true"
      aria-hidden="true"
    >
      <div className={styles.mask}>
        <canvas ref={canvasRef} className={styles.canvas} />
      </div>
    </div>
  );
}
