"use client";

import { useEffect, useRef } from "react";
import type { BufferGeometry, Material, Texture } from "three";
import styles from "./ThreadField.module.css";

type Three = typeof import("three");

const TAU = Math.PI * 2;
const STATIC_TIME = 6.4;

/* --------------------------------------------------------------------------
   Ribbon geometry helpers. Everything is defined in world units; the camera
   sits at z = 14, so the ribbon enters lower-left off screen, climbs in an
   S-curve, and settles at a bright focal point in the upper right.
   -------------------------------------------------------------------------- */

const spineX = (t: number, time: number) =>
  -10.4 + 18.8 * t + Math.sin(t * 5.1 + time * 0.17) * 0.32;

const spineY = (t: number, time: number) => {
  const rise = t * t * t * (t * (t * 6 - 15) + 10);
  const bell = Math.sin(Math.PI * t);
  return (
    -3 + 5.3 * rise + Math.sin(t * Math.PI * 2.15 - time * 0.24) * 0.72 * bell
  );
};

const spineZ = (t: number, time: number) =>
  Math.sin(t * Math.PI * 1.12 + 0.45) * 2.2 +
  Math.cos(t * 5.4 - time * 0.15) * 0.32;

/* --------------------------------------------------------------------------
   Shaders. Custom ShaderMaterials keep everything in one additive pass, so
   there is no post-processing bloom pass to pay for on mobile.
   -------------------------------------------------------------------------- */

const LINE_VERTEX = /* glsl */ `
  uniform float uTime;
  attribute float aT;
  attribute float aSeed;
  attribute vec3 aColor;
  varying vec3 vColor;
  varying float vAlpha;

  void main() {
    float fadeEnds = smoothstep(0.0, 0.09, aT) * (1.0 - smoothstep(0.8, 1.0, aT));
    float flow = 0.74 + 0.26 * sin(aT * 13.0 - uTime * 1.15 + aSeed * 6.2831853);
    vColor = aColor;
    vAlpha = fadeEnds * flow;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const LINE_FRAGMENT = /* glsl */ `
  varying vec3 vColor;
  varying float vAlpha;

  void main() {
    gl_FragColor = vec4(vColor, vAlpha);
    #include <colorspace_fragment>
  }
`;

const MOTE_VERTEX = /* glsl */ `
  uniform float uTime;
  uniform float uPixelRatio;
  attribute float aSize;
  attribute float aAlpha;
  attribute float aSeed;
  attribute vec3 aColor;
  varying vec3 vColor;
  varying float vAlpha;

  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mv;
    gl_PointSize = aSize * uPixelRatio * (15.0 / max(1.0, -mv.z));
    float twinkle = 0.62 + 0.38 * sin(uTime * 1.5 + aSeed * 6.2831853);
    vColor = aColor;
    vAlpha = aAlpha * twinkle;
  }
`;

const MOTE_FRAGMENT = /* glsl */ `
  varying vec3 vColor;
  varying float vAlpha;

  void main() {
    float d = length(gl_PointCoord - vec2(0.5)) * 2.0;
    float soft = pow(smoothstep(1.0, 0.0, d), 2.6);
    float core = smoothstep(0.42, 0.0, d);
    gl_FragColor = vec4(vColor * (0.72 + 0.55 * core), soft * vAlpha);
    #include <colorspace_fragment>
  }
`;

type LineDatum = {
  geometry: BufferGeometry;
  positions: Float32Array;
  params: {
    rf: number;
    phase: number;
    twist: number;
    twistSpeed: number;
    wobble: number;
    wobbleAmp: number;
    tFreq: number;
  };
};

type ParticleDatum = {
  s0: number;
  speed: number;
  radius: number;
  angle: number;
  size: number;
  alpha: number;
  seed: number;
};

function createSeededRandom(seedStart: number) {
  let seed = seedStart;
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function createGlowTexture(THREE: Three): Texture {
  const canvas = document.createElement("canvas");
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const gradient = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
    gradient.addColorStop(0, "rgba(255, 255, 255, 1)");
    gradient.addColorStop(0.1, "rgba(232, 226, 255, 0.92)");
    gradient.addColorStop(0.26, "rgba(168, 154, 255, 0.4)");
    gradient.addColorStop(0.56, "rgba(118, 132, 255, 0.1)");
    gradient.addColorStop(1, "rgba(118, 132, 255, 0)");
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, 128, 128);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

function mountScene(THREE: Three, host: HTMLElement): () => void {
  const canvas = document.createElement("canvas");
  canvas.className = styles.canvas;
  canvas.setAttribute("aria-hidden", "true");

  // Create the renderer first: if WebGL is unavailable the constructor throws
  // and no orphan canvas is ever attached to the page.
  const renderer = new THREE.WebGLRenderer({
    canvas,
    alpha: true,
    antialias: true,
    powerPreference: "high-performance",
  });
  renderer.setClearColor(0x000000, 0);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  host.appendChild(canvas);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(36, 1, 0.1, 80);
  camera.position.set(0, 0, 14);

  // rig handles layout (scale / offset); world handles parallax rotation.
  const rig = new THREE.Group();
  const world = new THREE.Group();
  rig.add(world);
  scene.add(rig);

  const geometries: BufferGeometry[] = [];
  const materials: Material[] = [];
  const textures: Texture[] = [];

  const rand = createSeededRandom(20261222);
  const smallScreen = window.innerWidth < 700;

  const C_VIOLET = new THREE.Color("#a596ff");
  const C_PERI = new THREE.Color("#7d8fff");
  const C_PALE = new THREE.Color("#e6e0ff");

  /* ----------------------------- Threads ----------------------------- */

  const SEG = 132;
  const lineCount = smallScreen ? 34 : 47;

  const lineMaterial = new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 } },
    vertexShader: LINE_VERTEX,
    fragmentShader: LINE_FRAGMENT,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    depthTest: false,
  });
  materials.push(lineMaterial);

  const lines: LineDatum[] = [];
  for (let i = 0; i < lineCount; i++) {
    const core = rand() < 0.3;
    const rf = core
      ? 0.06 + rand() * 0.3
      : 0.38 + 0.62 * Math.pow(rand(), 0.72);

    const params = {
      rf,
      phase: i * 2.39996323 + (rand() - 0.5) * 0.5,
      twist: 4.5 + (rand() - 0.5) * 0.8,
      twistSpeed: 0.17 + (rand() - 0.5) * 0.07,
      wobble: rand() * TAU,
      wobbleAmp: 0.035 + rand() * 0.085,
      tFreq: 6.5 + rand() * 5.5,
    };

    const positions = new Float32Array((SEG + 1) * 3);
    const tValues = new Float32Array(SEG + 1);
    const seeds = new Float32Array(SEG + 1);
    const colors = new Float32Array((SEG + 1) * 3);

    const pick = rand();
    const color =
      pick < 0.5
        ? C_VIOLET.clone()
        : pick < 0.85
          ? C_PERI.clone()
          : C_PALE.clone();
    if (rand() < 0.32) color.lerp(C_PALE, 0.35);
    color.multiplyScalar(
      (core ? 0.56 : 0.36) + rand() * 0.32,
    );

    const seed = (params.phase / TAU) % 1;
    for (let j = 0; j <= SEG; j++) {
      tValues[j] = j / SEG;
      seeds[j] = seed;
      colors[j * 3] = color.r;
      colors[j * 3 + 1] = color.g;
      colors[j * 3 + 2] = color.b;
    }

    const geometry = new THREE.BufferGeometry();
    const positionAttr = new THREE.BufferAttribute(positions, 3);
    positionAttr.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute("position", positionAttr);
    geometry.setAttribute("aT", new THREE.BufferAttribute(tValues, 1));
    geometry.setAttribute("aSeed", new THREE.BufferAttribute(seeds, 1));
    geometry.setAttribute("aColor", new THREE.BufferAttribute(colors, 3));
    geometries.push(geometry);

    const line = new THREE.Line(geometry, lineMaterial);
    line.frustumCulled = false;
    world.add(line);

    lines.push({ geometry, positions, params });
  }

  /* --------------------------- Shared frames -------------------------- */

  const frames = {
    bx: new Float32Array(SEG + 1),
    by: new Float32Array(SEG + 1),
    bz: new Float32Array(SEG + 1),
    ix: new Float32Array(SEG + 1),
    iy: new Float32Array(SEG + 1),
    iz: new Float32Array(SEG + 1),
    ux: new Float32Array(SEG + 1),
    uy: new Float32Array(SEG + 1),
    uz: new Float32Array(SEG + 1),
    w: new Float32Array(SEG + 1),
    bell: new Float32Array(SEG + 1),
  };

  function updateFrames(time: number) {
    const e = 0.002;
    for (let j = 0; j <= SEG; j++) {
      const t = j / SEG;
      const bx = spineX(t, time);
      const by = spineY(t, time);
      const bz = spineZ(t, time);
      frames.bx[j] = bx;
      frames.by[j] = by;
      frames.bz[j] = bz;

      let tx = spineX(t + e, time) - spineX(t - e, time);
      let ty = spineY(t + e, time) - spineY(t - e, time);
      let tz = spineZ(t + e, time) - spineZ(t - e, time);
      const tl = Math.hypot(tx, ty, tz) || 1;
      tx /= tl;
      ty /= tl;
      tz /= tl;

      // across = normalize(cross(tangent, worldUp(0, 1, 0)))
      let ix = -tz;
      const iz = tx;
      const il = Math.hypot(ix, iz) || 1;
      ix /= il;
      const niz = iz / il;

      // upLocal = cross(across, tangent)
      frames.ix[j] = ix;
      frames.iy[j] = 0;
      frames.iz[j] = niz;
      frames.ux[j] = -niz * ty;
      frames.uy[j] = niz * tx - ix * tz;
      frames.uz[j] = ix * ty;

      const bell = Math.pow(Math.max(0, Math.sin(Math.PI * t)), 0.9);
      frames.bell[j] = bell;
      frames.w[j] =
        0.075 + 0.8 * bell * (0.86 + 0.14 * Math.sin(t * 6.2 + time * 0.42));
    }
  }

  function updateLines(time: number) {
    for (let li = 0; li < lines.length; li++) {
      const { positions, params: p } = lines[li];
      for (let j = 0; j <= SEG; j++) {
        const t = j / SEG;
        const w = frames.w[j] * p.rf;
        const angle =
          p.phase +
          t * p.twist +
          time * p.twistSpeed +
          Math.sin(t * 5.5 + time * 0.35 + p.phase) * 0.22;
        const cs = Math.cos(angle);
        const sn = Math.sin(angle);
        const wave =
          Math.sin(t * p.tFreq + time * 0.7 + p.wobble) *
          p.wobbleAmp *
          (0.25 + 0.75 * frames.bell[j]);
        const offI =
          cs * w +
          Math.cos(t * p.tFreq * 0.62 + time * 0.5 + p.wobble) *
            p.wobbleAmp *
            0.5;
        const offU = sn * w * 0.44 + wave;

        const k = j * 3;
        positions[k] =
          frames.bx[j] + frames.ix[j] * offI + frames.ux[j] * offU;
        positions[k + 1] =
          frames.by[j] + frames.iy[j] * offI + frames.uy[j] * offU;
        positions[k + 2] =
          frames.bz[j] + frames.iz[j] * offI + frames.uz[j] * offU;
      }
      lines[li].geometry.attributes.position.needsUpdate = true;
    }
  }

  /* --------------- Motes: sparks riding the ribbon + dust -------------- */

  const moteMaterial = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uPixelRatio: { value: 1 },
    },
    vertexShader: MOTE_VERTEX,
    fragmentShader: MOTE_FRAGMENT,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    depthTest: false,
  });
  materials.push(moteMaterial);

  const particleCount = smallScreen ? 78 : 138;
  const particles: ParticleDatum[] = [];
  const pPositions = new Float32Array(particleCount * 3);
  const pColors = new Float32Array(particleCount * 3);
  const pSizes = new Float32Array(particleCount);
  const pAlphas = new Float32Array(particleCount);
  const pSeeds = new Float32Array(particleCount);

  for (let i = 0; i < particleCount; i++) {
    const big = rand() < 0.07;
    particles.push({
      s0: rand(),
      speed: 0.014 + rand() * 0.034,
      radius: 0.2 + rand() * 0.85,
      angle: rand() * TAU,
      size: big ? 12 + rand() * 14 : 1.8 + rand() * 3.8,
      alpha: big ? 0.28 + rand() * 0.2 : 0.32 + rand() * 0.42,
      seed: rand(),
    });

    const pick = rand();
    const color =
      pick < 0.5
        ? C_VIOLET.clone()
        : pick < 0.82
          ? C_PERI.clone()
          : C_PALE.clone();
    pColors[i * 3] = color.r;
    pColors[i * 3 + 1] = color.g;
    pColors[i * 3 + 2] = color.b;
    pSizes[i] = particles[i].size;
    pAlphas[i] = particles[i].alpha;
    pSeeds[i] = particles[i].seed;
  }

  const pGeometry = new THREE.BufferGeometry();
  pGeometry.setAttribute(
    "position",
    new THREE.BufferAttribute(pPositions, 3).setUsage(THREE.DynamicDrawUsage),
  );
  pGeometry.setAttribute("aColor", new THREE.BufferAttribute(pColors, 3));
  pGeometry.setAttribute("aSize", new THREE.BufferAttribute(pSizes, 1));
  pGeometry.setAttribute(
    "aAlpha",
    new THREE.BufferAttribute(pAlphas, 1).setUsage(THREE.DynamicDrawUsage),
  );
  pGeometry.setAttribute("aSeed", new THREE.BufferAttribute(pSeeds, 1));
  geometries.push(pGeometry);

  const points = new THREE.Points(pGeometry, moteMaterial);
  points.frustumCulled = false;
  world.add(points);

  function updateParticles(time: number) {
    for (let i = 0; i < particles.length; i++) {
      const p = particles[i];
      const s = (p.s0 + time * p.speed) % 1;
      const t = 0.02 + s * 0.95;
      const j = Math.min(SEG, Math.round(t * SEG));
      const w = frames.w[j] * p.radius;
      const angle =
        p.angle +
        t * 4.6 +
        time * 0.28 +
        Math.sin(t * 5 + p.seed * TAU) * 0.3;
      const offI = Math.cos(angle) * w;
      const offU =
        Math.sin(angle) * w * 0.44 +
        Math.sin(t * 9 + time * 0.8 + p.seed * TAU) * 0.08;

      pPositions[i * 3] =
        frames.bx[j] + frames.ix[j] * offI + frames.ux[j] * offU;
      pPositions[i * 3 + 1] =
        frames.by[j] + frames.iy[j] * offI + frames.uy[j] * offU;
      pPositions[i * 3 + 2] =
        frames.bz[j] + frames.iz[j] * offI + frames.uz[j] * offU;

      const fade = Math.pow(Math.sin(Math.PI * s), 0.65);
      pAlphas[i] = p.alpha * fade;
    }
    pGeometry.attributes.position.needsUpdate = true;
    pGeometry.attributes.aAlpha.needsUpdate = true;
  }

  // Soft, still dust in the background gives the scene depth without motion cost.
  const dustCount = smallScreen ? 34 : 60;
  const dPositions = new Float32Array(dustCount * 3);
  const dColors = new Float32Array(dustCount * 3);
  const dSizes = new Float32Array(dustCount);
  const dAlphas = new Float32Array(dustCount);
  const dSeeds = new Float32Array(dustCount);
  for (let i = 0; i < dustCount; i++) {
    dPositions[i * 3] = (rand() * 2 - 1) * 11;
    dPositions[i * 3 + 1] = (rand() * 2 - 1) * 6;
    dPositions[i * 3 + 2] = -7 + rand() * 5;
    const pick = rand();
    const color = pick < 0.6 ? C_VIOLET : C_PERI;
    dColors[i * 3] = color.r * 0.75;
    dColors[i * 3 + 1] = color.g * 0.75;
    dColors[i * 3 + 2] = color.b * 0.75;
    dSizes[i] = 1.1 + rand() * 2.2;
    dAlphas[i] = 0.12 + rand() * 0.22;
    dSeeds[i] = rand();
  }
  const dGeometry = new THREE.BufferGeometry();
  dGeometry.setAttribute("position", new THREE.BufferAttribute(dPositions, 3));
  dGeometry.setAttribute("aColor", new THREE.BufferAttribute(dColors, 3));
  dGeometry.setAttribute("aSize", new THREE.BufferAttribute(dSizes, 1));
  dGeometry.setAttribute("aAlpha", new THREE.BufferAttribute(dAlphas, 1));
  dGeometry.setAttribute("aSeed", new THREE.BufferAttribute(dSeeds, 1));
  geometries.push(dGeometry);

  const dust = new THREE.Points(dGeometry, moteMaterial);
  dust.frustumCulled = false;
  world.add(dust);

  /* --------------------------- Focal glow ----------------------------- */

  const glowTexture = createGlowTexture(THREE);
  textures.push(glowTexture);

  const haloMaterial = new THREE.SpriteMaterial({
    map: glowTexture,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    depthTest: false,
    opacity: 0.62,
  });
  const coreMaterial = new THREE.SpriteMaterial({
    map: glowTexture,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    depthTest: false,
    opacity: 0.95,
  });
  materials.push(haloMaterial, coreMaterial);

  const halo = new THREE.Sprite(haloMaterial);
  halo.scale.set(3.2, 3.2, 1);
  const core = new THREE.Sprite(coreMaterial);
  core.scale.set(0.95, 0.95, 1);
  world.add(halo, core);

  function updateGlow(time: number) {
    const t = 0.905;
    const gx = spineX(t, time) + 0.25;
    const gy = spineY(t, time) + 0.5;
    const gz = spineZ(t, time) + 0.4;
    halo.position.set(gx, gy, gz);
    core.position.set(gx, gy, gz);

    const pulse = 1 + Math.sin(time * 1.1) * 0.06;
    halo.scale.set(3.2 * pulse, 3.2 * pulse, 1);
    haloMaterial.opacity = 0.58 + 0.1 * Math.sin(time * 1.1 + 0.7);
    coreMaterial.opacity = 0.88 + 0.08 * Math.sin(time * 1.1 + 0.3);
  }

  /* ------------------------- Layout + animation ----------------------- */

  let pixelRatio = 1;

  function applyViewport() {
    const width = host.clientWidth || window.innerWidth;
    const height = host.clientHeight || window.innerHeight;
    const aspect = width / Math.max(1, height);

    pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
    renderer.setPixelRatio(pixelRatio);
    renderer.setSize(width, height, false);
    moteMaterial.uniforms.uPixelRatio.value = pixelRatio;

    camera.aspect = aspect;

    if (width < 680) {
      // Portrait phones: lift the ribbon into the open space above the headline.
      rig.scale.setScalar(0.58);
      rig.position.set(1.15, 1.9, 0);
      camera.fov = 38;
      camera.position.z = 14.5;
    } else if (aspect < 1.2) {
      rig.scale.setScalar(0.82);
      rig.position.set(0.6, 0.95, 0);
      camera.fov = 36;
      camera.position.z = 14;
    } else {
      rig.scale.setScalar(1);
      rig.position.set(0, 0.35, 0);
      camera.fov = 36;
      camera.position.z = 14;
    }
    camera.updateProjectionMatrix();
  }

  const pointer = { x: 0, y: 0, tx: 0, ty: 0 };

  function updateScene(time: number, dt: number) {
    const ease = Math.min(1, dt * 3.2);
    pointer.x += (pointer.tx - pointer.x) * ease;
    pointer.y += (pointer.ty - pointer.y) * ease;

    world.rotation.y = Math.sin(time * 0.1) * 0.05 + pointer.x * 0.2;
    world.rotation.x = -0.025 + pointer.y * 0.1;
    world.rotation.z = Math.sin(time * 0.08) * 0.012 + pointer.x * 0.02;

    updateFrames(time);
    updateLines(time);
    updateParticles(time);
    updateGlow(time);

    lineMaterial.uniforms.uTime.value = time;
    moteMaterial.uniforms.uTime.value = time;
  }

  let rafId = 0;
  let running = false;
  let lastFrame = 0;
  let elapsed = 0;

  function draw(time: number) {
    updateScene(time, 0);
    renderer.render(scene, camera);
    if (host.dataset.ready !== "true") host.dataset.ready = "true";
  }

  function tick(now: number) {
    if (!running) return;
    rafId = requestAnimationFrame(tick);
    const dt = Math.min(0.05, Math.max(0, (now - lastFrame) / 1000));
    lastFrame = now;
    elapsed += dt;
    updateScene(elapsed, dt);
    renderer.render(scene, camera);
  }

  function startAnimation() {
    if (running) return;
    running = true;
    lastFrame = performance.now();
    rafId = requestAnimationFrame(tick);
  }

  function stopAnimation() {
    running = false;
    cancelAnimationFrame(rafId);
  }

  const motionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
  let reduceMotion = motionQuery.matches;

  function renderStatic() {
    draw(STATIC_TIME);
  }

  function onMotionChange() {
    reduceMotion = motionQuery.matches;
    stopAnimation();
    if (reduceMotion) {
      pointer.tx = 0;
      pointer.ty = 0;
      pointer.x = 0;
      pointer.y = 0;
      renderStatic();
    } else {
      elapsed = 0;
      if (!document.hidden) startAnimation();
    }
  }

  function onVisibilityChange() {
    if (document.hidden) {
      stopAnimation();
    } else if (!reduceMotion) {
      startAnimation();
    }
  }

  function onPointerMove(event: PointerEvent) {
    if (reduceMotion || event.pointerType === "touch") return;
    pointer.tx = (event.clientX / window.innerWidth - 0.5) * 2;
    pointer.ty = (event.clientY / window.innerHeight - 0.5) * 2;
  }

  function onPointerReset() {
    pointer.tx = 0;
    pointer.ty = 0;
  }

  applyViewport();
  elapsed = reduceMotion ? STATIC_TIME : 0;
  renderStatic();

  const resizeObserver = new ResizeObserver(() => {
    applyViewport();
    if (reduceMotion) {
      renderStatic();
    } else {
      renderer.render(scene, camera);
    }
  });
  resizeObserver.observe(host);

  motionQuery.addEventListener("change", onMotionChange);
  document.addEventListener("visibilitychange", onVisibilityChange);
  window.addEventListener("pointermove", onPointerMove, { passive: true });
  window.addEventListener("blur", onPointerReset);

  if (!reduceMotion && !document.hidden) startAnimation();

  return () => {
    stopAnimation();
    resizeObserver.disconnect();
    motionQuery.removeEventListener("change", onMotionChange);
    document.removeEventListener("visibilitychange", onVisibilityChange);
    window.removeEventListener("pointermove", onPointerMove);
    window.removeEventListener("blur", onPointerReset);

    for (const geometry of geometries) geometry.dispose();
    for (const material of materials) material.dispose();
    for (const texture of textures) texture.dispose();
    renderer.dispose();
    canvas.remove();
    delete host.dataset.ready;
  };
}

export default function ThreadField() {
  const hostRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    let cancelled = false;
    let teardown: (() => void) | undefined;

    // Three.js is loaded only in the browser, after the hero has painted.
    import("three")
      .then((THREE) => {
        if (cancelled) return;
        try {
          teardown = mountScene(THREE, host);
        } catch (error) {
          console.warn("ThreadField: WebGL scene unavailable.", error);
          host.querySelector("canvas")?.remove();
          host.dataset.state = "fallback";
        }
      })
      .catch((error) => {
        console.warn("ThreadField: could not load Three.js.", error);
        host.querySelector("canvas")?.remove();
        host.dataset.state = "fallback";
      });

    return () => {
      cancelled = true;
      teardown?.();
    };
  }, []);

  return <div ref={hostRef} className={styles.host} aria-hidden="true" />;
}
