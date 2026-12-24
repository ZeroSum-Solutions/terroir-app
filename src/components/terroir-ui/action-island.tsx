"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { frame, motion } from "motion/react";
import { useTerroirReducedMotion } from "./use-reduced-motion";
import { ChevronDown, X } from "lucide-react";
import { PressButton } from "./press-button";
import { motionTransition } from "./motion";
import { SECTION_ROW_SURFACE, SectionRow } from "./section-row";

/** `onOpenChange` hears when a person opens or closes it. Give `hint` when it stands as its own page section: closed, it is then a full-width row like the sections around it. */
export function ActionIsland({ label, title, hint, children, dirty = false, defaultOpen = false, blockedMessage = "Your draft stays here. Resolve it before closing.", onOpenChange }: { label: string; title: string; hint?: string; children: ReactNode; dirty?: boolean; defaultOpen?: boolean; blockedMessage?: string; onOpenChange?: (open: boolean) => void }) {
  const [open, setOpen] = useState(defaultOpen);
  const [blocked, setBlocked] = useState(false);
  const [lastDirty, setLastDirty] = useState(dirty);
  const reduced = useTerroirReducedMotion();
  const panelId = useId();
  const titleId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const keyboardIntent = useRef(false);

  // A resolved draft must not leave its warning attached to a later draft.
  if (lastDirty !== dirty) {
    setLastDirty(dirty);
    setBlocked(false);
  }

  useEffect(() => { if (open) heading.current?.focus(); }, [open]);

  function keepKeyboardFocusVisible() {
    const active = panel.current?.ownerDocument.activeElement;
    if (!keyboardIntent.current || !(active instanceof HTMLElement) || !panel.current?.contains(active) || !active.matches(":focus-visible")) return;
    const { top, right, bottom, left } = active.getBoundingClientRect();
    if (top < 0 || left < 0 || bottom > window.innerHeight || right > window.innerWidth) {
      active.scrollIntoView({ behavior: "instant", block: "center", inline: "nearest" });
    }
  }

  function close() {
    if (dirty) { setBlocked(true); return; }
    setOpen(false);
    setBlocked(false);
    trigger.current?.focus();
    onOpenChange?.(false);
  }
  function show() {
    setOpen(true);
    onOpenChange?.(true);
  }

  return (
    <div className="flex justify-start">
      <motion.section
        initial={false}
        layout={!reduced}
        layoutDependency={open}
        onKeyDownCapture={() => { keyboardIntent.current = true; }}
        onPointerDownCapture={() => { keyboardIntent.current = false; }}
        onLayoutAnimationComplete={() => frame.postRender(keepKeyboardFocusVisible)}
        data-motion={reduced ? "none" : "spring"}
        animate={{ borderRadius: open || hint ? "var(--radius-card)" : "var(--radius-pill)" }}
        transition={motionTransition(reduced)}
        onKeyDown={(event) => { if (event.key === "Escape" && open && !event.defaultPrevented) { event.preventDefault(); event.stopPropagation(); close(); } }}
        className={hint ? `w-full ${SECTION_ROW_SURFACE}` : `border border-edge bg-surface-raised shadow-card ${open ? "w-full max-w-(--container-prose)" : "w-fit max-w-full"}`}
      >
        {hint ? <SectionRow ref={trigger} label={label} hint={hint} expanded={open} controls={panelId} onClick={() => open ? close() : show()} /> : <button ref={trigger} type="button" aria-expanded={open} aria-controls={panelId} onClick={() => open ? close() : show()} className="flex min-h-11 w-full items-center justify-center gap-xs rounded-pill px-lg py-sm text-control font-medium text-ink focus-ring">
          {!open ? <motion.span data-continuity-marker="" aria-hidden="true" layoutId={reduced ? undefined : `${panelId}-continuity`} transition={motionTransition(reduced)} className="size-2 shrink-0 rounded-full bg-ink" /> : null}
          {label}<ChevronDown size={16} strokeWidth={1.75} aria-hidden="true" />
        </button>}
        {!open && dirty ? <p className={`pb-xs text-caption text-ink-soft ${hint ? "px-md" : "px-lg text-center"}`}>Draft retained · open to resume</p> : null}
        {open ? (
          <div ref={panel} id={panelId} role="region" aria-labelledby={titleId} className={hint ? "px-md pb-md" : "px-lg pb-lg"}>
            <div className="mb-md flex items-start justify-between gap-md border-t border-rule pt-md">
              <h3 id={titleId} ref={heading} tabIndex={-1} className="inline-flex items-start gap-xs font-serif text-subheading text-ink focus-ring">
                {hint ? null : <motion.span data-continuity-marker="" aria-hidden="true" layoutId={reduced ? undefined : `${panelId}-continuity`} transition={motionTransition(reduced)} className="mt-[0.5em] size-2 shrink-0 rounded-full bg-ink" />}
                {title}
              </h3>
              <PressButton aria-label="Close action panel" onClick={close} className="shrink-0 p-xs"><X size={20} strokeWidth={1.75} aria-hidden="true" /></PressButton>
            </div>
            {children}
            {blocked && dirty ? <p role="status" className="mt-sm text-control text-ink-soft">{blockedMessage}</p> : null}
          </div>
        ) : null}
      </motion.section>
    </div>
  );
}
