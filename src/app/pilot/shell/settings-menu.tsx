"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Settings, X } from "lucide-react";

/**
 * Settings sit last. On a phone they fold behind one header button so the
 * work keeps the screen; from 1024px the panel is always shown at the foot of
 * the sidebar and the button is hidden (lit-rack.css). The hook keeps the two
 * halves in step while the shell places them apart.
 */
export function useSettingsMenu(resetKey: string) {
  const panelId = useId();
  const [open, setOpen] = useState(false);
  const [openedFor, setOpenedFor] = useState(resetKey);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  // Navigating closes the menu.
  if (openedFor !== resetKey) { setOpenedFor(resetKey); setOpen(false); }

  useEffect(() => {
    if (!open) return;
    panelRef.current?.querySelector<HTMLElement>("a[href], button:not(:disabled)")?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      toggleRef.current?.focus();
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && !panelRef.current?.contains(target) && !toggleRef.current?.contains(target)) setOpen(false);
    };
    // Tabbing out of the menu closes it, so it never sits over content or takes Escape from another control.
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target as Node | null;
      if (target && !panelRef.current?.contains(target) && !toggleRef.current?.contains(target)) setOpen(false);
    };
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown);
    return () => { document.removeEventListener("focusin", onFocusIn); document.removeEventListener("keydown", onKeyDown); document.removeEventListener("pointerdown", onPointerDown); };
  }, [open]);

  const toggle = (
    <button
      ref={toggleRef}
      type="button"
      className="lit-rack-settings-toggle focus-ring"
      aria-expanded={open}
      aria-controls={panelId}
      aria-label="Settings"
      onClick={() => setOpen((value) => !value)}
    >
      {open ? <X size={20} aria-hidden="true" /> : <Settings size={20} strokeWidth={1.75} aria-hidden="true" />}
    </button>
  );
  const panel = (children: ReactNode) => (
    <div ref={panelRef} id={panelId} className="lit-rack-settings" data-open={open ? "true" : "false"}>
      {children}
    </div>
  );
  return { toggle, panel };
}
