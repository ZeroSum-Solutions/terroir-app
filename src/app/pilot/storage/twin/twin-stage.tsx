"use client";

import { ArrowLeft, ArrowRight, ChevronLeft, ChevronRight, Compass, RotateCcw, ZoomIn, ZoomOut } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState, type PointerEvent } from "react";

import type { Corners } from "@/domains/pilot/storage/port";
import type { CutoutAnalysis } from "./cutout-analyzer";
import { CellarTwinRenderer, DEFAULT_CAMERA, type TwinCameraState } from "./gl-renderer";
import { aspectFromCorners } from "./homography";
import type { OpeningLedgerDiff } from "./scene-diff";
import type { CaseMeta, OpeningGeometry, RoomWall } from "./scene-types";
import styles from "./twin.module.css";

const clamp = (v: number, min: number, max: number) => Math.min(Math.max(v, min), max);

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export type TwinStageProps = {
  photoSource: TexImageSource | null;
  photoWidth: number;
  photoHeight: number;
  corners: Corners;
  recessDepth: number;
  eyeDistance: number;
  eyeOffset: readonly [number, number];
  cutout: CutoutAnalysis | null;
  openings: readonly OpeningGeometry[];
  diffs: ReadonlyMap<string, OpeningLedgerDiff>;
  hasConfirmedSnapshot: boolean;
  cases: Readonly<Record<string, CaseMeta>>;
  walls: readonly RoomWall[];
  selectedKey: string | null;
  litKey: string | null;
  modeLabel: string;
  onSelectOpening: (opening: OpeningGeometry) => void;
  onUnavailable: () => void;
};

/**
 * Interactive WebGL2 viewport for the Real-Photo 3D Cellar Cutout Twin.
 *
 * Renderer initializes ONCE (`useEffectEvent` stabilizes `onUnavailable`). Photo upload,
 * cutout mask upload, mesh build, and camera render run independently without cascading
 * React re-renders. Pointer drag/pick attaches strictly to `<canvas>` so HUD buttons never
 * press through to the rack.
 */
export function TwinStage({
  photoSource,
  photoWidth,
  photoHeight,
  corners,
  recessDepth,
  eyeDistance,
  eyeOffset,
  cutout,
  openings,
  diffs,
  hasConfirmedSnapshot,
  cases,
  walls,
  selectedKey,
  litKey,
  modeLabel,
  onSelectOpening,
  onUnavailable,
}: TwinStageProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<CellarTwinRenderer | null>(null);
  const [camera, setCamera] = useState<TwinCameraState>(DEFAULT_CAMERA);
  const [pullProgress, setPullProgress] = useState(0);
  const [contextLost, setContextLost] = useState(false);
  const [restoreTick, setRestoreTick] = useState(0);
  const [lastFramedLit, setLastFramedLit] = useState<string | null>(null);
  const dragRef = useRef<{ id: number; startX: number; startY: number; baseYaw: number; basePitch: number; moved: boolean } | null>(null);

  const cameraRef = useRef(camera);
  const wallsRef = useRef(walls);

  const notifyUnavailable = useEffectEvent(onUnavailable);
  const isMultiWall = walls.length > 1;
  const maxYaw = isMultiWall ? 58 : 16;
  const maxPitch = 10;
  const wallAspect = aspectFromCorners(corners, photoWidth, photoHeight);

  if (litKey !== lastFramedLit) {
    setLastFramedLit(litKey);
    if (litKey) {
      const target = openings.find((o) => o.key === litKey);
      if (target) {
        setCamera((prev) => ({
          ...prev,
          yawDeg: clamp((target.center.x - 0.5) * -14, -maxYaw, maxYaw),
          pitchDeg: clamp((0.5 - target.center.y) * 8, -maxPitch, maxPitch),
          panX: clamp((target.center.x - 0.5) * 0.45, -0.4, 0.4),
          panY: clamp((target.center.y - 0.5) * 0.45, -0.4, 0.4),
          zoom: Math.max(prev.zoom, 1.25),
        }));
      }
    }
  }

  // Keep refs synchronized for zero-re-render ResizeObserver and texture-upload draws.
  useEffect(() => {
    cameraRef.current = camera;
    wallsRef.current = walls;
  }, [camera, walls]);

  // 1. Initialize WebGL2 renderer ONCE and observe canvas resizes.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const renderer = new CellarTwinRenderer(
      canvas,
      () => setContextLost(true),
      () => {
        setContextLost(false);
        setRestoreTick((t) => t + 1);
      },
    );
    if (!renderer.ready) {
      renderer.dispose();
      notifyUnavailable();
      return;
    }
    rendererRef.current = renderer;
    const observer = typeof ResizeObserver !== "undefined"
      ? new ResizeObserver(() => rendererRef.current?.render(cameraRef.current, wallsRef.current))
      : null;
    observer?.observe(canvas);
    return () => {
      observer?.disconnect();
      renderer.dispose();
      rendererRef.current = null;
    };
  }, []);

  // 2. Upload photo texture ONLY when photo changes or WebGL context restores.
  useEffect(() => {
    const renderer = rendererRef.current;
    if (!renderer?.ready) return;
    renderer.uploadPhoto(photoSource);
    renderer.render(cameraRef.current, wallsRef.current);
  }, [photoSource, restoreTick]);

  // 3. Upload alpha cutout mask ONLY when cutout analysis changes or context restores.
  useEffect(() => {
    const renderer = rendererRef.current;
    if (!renderer?.ready || !cutout) return;
    renderer.uploadMask(cutout.frameAlpha, cutout.maskWidth, cutout.maskHeight);
    renderer.render(cameraRef.current, wallsRef.current);
  }, [cutout, restoreTick]);

  // 4. Smoothly animate bottle pull-out along +Z (instant snap under prefers-reduced-motion).
  useEffect(() => {
    let rafId = 0;
    if (!selectedKey) {
      rafId = requestAnimationFrame(() => setPullProgress(0));
      return () => cancelAnimationFrame(rafId);
    }
    if (prefersReducedMotion()) {
      rafId = requestAnimationFrame(() => setPullProgress(1));
      return () => cancelAnimationFrame(rafId);
    }
    const start = performance.now();
    const tick = (now: number) => {
      const t = clamp((now - start) / 220, 0, 1);
      setPullProgress(1 - (1 - t) ** 3);
      if (t < 1) rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [selectedKey]);

  // 5. Rebuild GPU geometry ONLY when geometry, occupancy, or pull changes.
  useEffect(() => {
    const renderer = rendererRef.current;
    if (!renderer?.ready) return;
    renderer.updateScene(corners, eyeDistance, eyeOffset, {
      wallAspect,
      recessDepth,
      openings,
      diffs,
      hasConfirmedSnapshot,
      emptyPatchCenter: cutout?.emptyPatchCenter ?? null,
      selectedKey,
      litKey,
      pullProgress,
      cases,
    });
    renderer.render(cameraRef.current, wallsRef.current);
  }, [corners, eyeDistance, eyeOffset, wallAspect, recessDepth, openings, diffs, hasConfirmedSnapshot, cutout, selectedKey, litKey, pullProgress, cases, restoreTick]);

  // 6. Redraw cleanly whenever camera or room wall list updates.
  useEffect(() => {
    const renderer = rendererRef.current;
    if (!renderer?.ready) return;
    renderer.render(camera, walls);
  }, [camera, walls]);

  function onCanvasPointerDown(event: PointerEvent<HTMLCanvasElement>) {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    dragRef.current = {
      id: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      baseYaw: camera.yawDeg,
      basePitch: camera.pitchDeg,
      moved: false,
    };
  }

  function onCanvasPointerMove(event: PointerEvent<HTMLCanvasElement>) {
    const drag = dragRef.current;
    if (!drag || drag.id !== event.pointerId) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (Math.hypot(dx, dy) > 5) drag.moved = true;
    setCamera((prev) => ({
      ...prev,
      yawDeg: clamp(drag.baseYaw + dx * 0.14, -maxYaw, maxYaw),
      pitchDeg: clamp(drag.basePitch - dy * 0.1, -maxPitch, maxPitch),
    }));
  }

  function onCanvasPointerUp(event: PointerEvent<HTMLCanvasElement>) {
    const drag = dragRef.current;
    if (!drag || drag.id !== event.pointerId) return;
    dragRef.current = null;
    if (!drag.moved && rendererRef.current) {
      const hit = rendererRef.current.pickOpening(event.clientX, event.clientY, openings);
      if (hit) onSelectOpening(hit);
    }
  }

  function stepSelection(delta: number) {
    if (openings.length === 0) return;
    const currentIdx = selectedKey ? openings.findIndex((o) => o.key === selectedKey) : -1;
    const nextIdx = currentIdx < 0 ? 0 : (currentIdx + delta + openings.length) % openings.length;
    onSelectOpening(openings[nextIdx]);
  }

  const adjustZoom = (delta: number) => setCamera((c) => ({ ...c, zoom: clamp(c.zoom + delta, 0.75, 2.4) }));
  const adjustYaw = (delta: number) => setCamera((c) => ({ ...c, yawDeg: clamp(c.yawDeg + delta, -maxYaw, maxYaw) }));

  return (
    <div className={styles.stageShell}>
      <div className={styles.viewport}>
        <canvas
          ref={canvasRef}
          role="img"
          aria-label={`3D cellar cutout twin (${modeLabel})`}
          className={styles.canvas}
          onPointerDown={onCanvasPointerDown}
          onPointerMove={onCanvasPointerMove}
          onPointerUp={onCanvasPointerUp}
          onPointerCancel={() => { dragRef.current = null; }}
        />
        <div className={styles.hudTop}>
          <span className={styles.hudPill}>
            <Compass size={15} aria-hidden="true" />
            <span>{modeLabel} · {Math.round(camera.yawDeg)}°</span>
          </span>
          {litKey ? (
            <span className={`${styles.hudPill} ${styles.hudPillLit}`}>
              Found slot {litKey.replace("/", " · C")}
            </span>
          ) : null}
        </div>
      </div>
      <div className={styles.hudBottom}>
        <span className={`${styles.hudPill} ${styles.hudHint}`}>
          {contextLost ? "Graphics paused — restoring view" : "Drag to orbit · Tap bottle, case or barrel"}
        </span>
        <div className={styles.hudGroup}>
          {openings.length > 0 ? (
            <>
              <button type="button" className={styles.iconBtn} aria-label="Previous opening" onClick={() => stepSelection(-1)}>
                <ChevronLeft size={16} aria-hidden="true" />
              </button>
              <button type="button" className={styles.iconBtn} aria-label="Next opening" onClick={() => stepSelection(1)}>
                <ChevronRight size={16} aria-hidden="true" />
              </button>
            </>
          ) : null}
          <button type="button" className={styles.iconBtn} aria-label="Orbit left" onClick={() => adjustYaw(-4)}>
            <ArrowLeft size={16} aria-hidden="true" />
          </button>
          <button type="button" className={styles.iconBtn} aria-label="Orbit right" onClick={() => adjustYaw(4)}>
            <ArrowRight size={16} aria-hidden="true" />
          </button>
          <button type="button" className={styles.iconBtn} aria-label="Zoom out" onClick={() => adjustZoom(-0.2)}>
            <ZoomOut size={16} aria-hidden="true" />
          </button>
          <button type="button" className={styles.iconBtn} aria-label="Zoom in" onClick={() => adjustZoom(0.2)}>
            <ZoomIn size={16} aria-hidden="true" />
          </button>
          <button
            type="button"
            className={styles.iconBtn}
            aria-label="Reset 3D view"
            onClick={() => {
              setCamera({ ...DEFAULT_CAMERA });
              rendererRef.current?.render(DEFAULT_CAMERA, wallsRef.current);
            }}
          >
            <RotateCcw size={15} aria-hidden="true" />
            <span>Reset</span>
          </button>
        </div>
      </div>
    </div>
  );
}
