"use client";

import { motion } from "motion/react";
import { Check, RotateCcw } from "lucide-react";
import { PressButton } from "@/lens/ui/press-button";
import { motionTransition } from "@/components/terroir-ui/motion";
import { useTerroirReducedMotion } from "@/components/terroir-ui/use-reduced-motion";
import { useDemoStore } from "@/lens/core/use-demo-store";

const UNDO_SECONDS = 10;

/** Shows only while the store says undo is possible. A grey glass drains across the pill as the 10 seconds run out. */
export function UndoBar() {
  const { state, undoSecondsLeft, undo } = useDemoStore();
  const reduced = useTerroirReducedMotion();
  const op = state.undo ? state.log.find((row) => row.operationId === state.undo?.operationId) : undefined;
  if (!op || undoSecondsLeft <= 0) return null;
  // The drain follows the store's own countdown, so a remount never restarts it. Each second eases linearly into the next.
  const left = Math.max(0, Math.min(1, (undoSecondsLeft - 1) / UNDO_SECONDS));
  return (
    <motion.div data-testid="undo-bar" role="status" initial={reduced ? false : { opacity: 0, scaleX: 0.3, y: 8 }} animate={{ opacity: 1, scaleX: 1, y: 0 }} transition={motionTransition(reduced)}
      className="glass-float relative mx-md mb-xs flex min-h-14 items-center gap-sm overflow-hidden rounded-pill py-3xs ps-xs pe-3xs">
      <motion.span aria-hidden="true" className="undo-drain" initial={false} animate={{ scaleX: left }} transition={reduced ? { duration: 0 } : { duration: 1, ease: "linear" }} />
      <span aria-hidden="true" className="btn-ink relative z-10 grid size-10 shrink-0 place-items-center rounded-full"><Check size={18} strokeWidth={2.25} /></span>
      <p className="relative z-10 min-w-0 flex-1 text-body-sm font-semibold leading-tight text-ink">
        {op.summary}
        <span className="block font-figure text-caption font-medium text-ink-soft" aria-label={`${undoSecondsLeft} seconds left to undo`}>{undoSecondsLeft} s to undo</span>
      </p>
      <PressButton data-testid="undo-button" onClick={undo} className="relative z-10 flex items-center gap-3xs"><RotateCcw size={16} aria-hidden="true" />Undo</PressButton>
    </motion.div>
  );
}
