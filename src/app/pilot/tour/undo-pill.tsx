"use client";

import { useEffect, useRef, useState } from "react";
import type { Change } from "./stock";
import type { EntryTrail } from "./undo-entries";

export const UNDO_MS = 10_000;

export type UndoState = { change: Change; until: number; trail: EntryTrail };
export type UndoHold = "hover" | "focus";

const RELEASED: Record<UndoHold, boolean> = { hover: false, focus: false };

/**
 * Keeps the last confirmed change undoable for ten seconds. The clock stops
 * while the pill is hovered or holds focus, and restarts in full only once
 * neither is true. Hover and focus are tracked apart, so leaving with the
 * pointer never restarts the clock under a keyboard user, or the reverse.
 */
export function useUndo() {
  const [undo, setUndo] = useState<UndoState | null>(null);
  const [paused, setPaused] = useState(false);
  // Read and written in event handlers only, so two releases in one tick see each other.
  const holds = useRef(RELEASED);

  useEffect(() => {
    if (!undo || paused) return;
    const timer = window.setTimeout(() => setUndo(null), Math.max(0, undo.until - Date.now()));
    return () => window.clearTimeout(timer);
  }, [undo, paused]);

  function release() {
    holds.current = RELEASED;
    setPaused(false);
  }

  return {
    undo,
    paused,
    start(change: Change, trail: EntryTrail) {
      release();
      setUndo({ change, trail, until: Date.now() + UNDO_MS });
    },
    hold(kind: UndoHold, on: boolean) {
      if (holds.current[kind] === on) return;
      holds.current = { ...holds.current, [kind]: on };
      const held = holds.current.hover || holds.current.focus;
      if (!held) setUndo((current) => current && { ...current, until: Date.now() + UNDO_MS });
      setPaused(held);
    },
    /** True while the undo window is still open. Call from event handlers only. */
    live() {
      return undo !== null && (paused || Date.now() < undo.until);
    },
    clear() {
      release();
      setUndo(null);
    },
  };
}

type UndoPillProps = {
  undo: UndoState | null;
  /** Announced after an undo, or after the pill goes away. */
  notice: string;
  onHold: (kind: UndoHold, on: boolean) => void;
  /** Escape leaves the pill; the owner returns focus to where the change began. */
  onLeave: () => void;
  onUndo: () => void;
};

/**
 * Floating receipt with an Undo control. It sits above the phone tab bar and
 * the bottom safe area, on the toast layer. The status line is always mounted
 * so screen readers hear each new receipt. Each new receipt takes focus, so
 * Undo is one key away for keyboard and screen reader users and the clock
 * waits for them; Escape goes back to the page.
 */
export function UndoPill({ undo, notice, onHold, onLeave, onUndo }: UndoPillProps) {
  const button = useRef<HTMLButtonElement>(null);
  const change = undo?.change;
  // The spoken receipt carries the change's own before and after figures, so two
  // like changes in a row (two pours, two recounts of one bin) never leave the
  // status text unchanged, and each confirmed change is announced.
  const text = undo ? `${undo.change.receipt} · Bin ${undo.change.wine.bin}` : "";
  const spoken = undo
    ? `${undo.change.receipt} in bin ${undo.change.wine.bin}: ${undo.change.summary}. Undo puts it back. The Undo button goes away after ${UNDO_MS / 1000} seconds, and waits while you point at it or it has focus.`
    : notice;

  useEffect(() => {
    if (change) button.current?.focus({ preventScroll: true });
  }, [change]);

  return (
    <>
      <span className="sr-only" role="status">
        {spoken}
      </span>
      {undo ? (
        <div
          data-tour-undo=""
          className="fixed left-1/2 z-[var(--z-toast)] flex w-max max-w-[calc(100vw-var(--spacing-lg))] -translate-x-1/2 items-center gap-md rounded-pill bg-surface-inverse py-3xs pl-md pr-xs text-body-sm text-on-inverse shadow-glass bottom-[calc(var(--chrome-tabbar-total)+var(--spacing-sm))] lg:bottom-[calc(var(--safe-bottom)+var(--spacing-lg))]"
          onMouseEnter={() => onHold("hover", true)}
          onMouseLeave={() => onHold("hover", false)}
          onFocus={() => onHold("focus", true)}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) onHold("focus", false);
          }}
        >
          <span className="tabular min-w-0 truncate">{text}</span>
          {/* The shared ring colour sits on the inverse pill here, so this ring is drawn inward in the pill's own ink. */}
          <button
            ref={button}
            type="button"
            onClick={onUndo}
            onKeyDown={(event) => {
              if (event.key !== "Escape") return;
              event.preventDefault();
              onLeave();
            }}
            className="min-h-11 min-w-11 rounded-pill px-xs font-semibold underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-on-inverse"
          >
            Undo
          </button>
        </div>
      ) : null}
    </>
  );
}
