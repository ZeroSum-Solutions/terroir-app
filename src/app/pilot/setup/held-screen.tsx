"use client";

import { createContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import type { Refused } from "./setup-api";

/** Why a page is held; a null message means it is being checked again. */
export type Held = { message: string | null };
/** `checked` is the session check that last confirmed whose page this is, and `failed` the latest one that couldn't. */
export type Confirmed = { checked: number | null; failed: { check: number; message: string } | null };
export const confirmedAt = (check: number): Confirmed => ({ checked: check, failed: null });
export const failedAt = (check: number, message: string): Confirmed => ({ checked: null, failed: { check, message } });

/** A page is shown only while its newest session check has confirmed it, so every return to the tab holds it at once. */
export function heldBy({ checked, failed }: Confirmed, check: number): Held | null {
  if (checked === check) return null;
  return { message: failed?.check === check ? failed.message : null };
}

/** A failure that may pass by itself. A refusal is an answer about this account, so nothing is held for it. */
export function mayPass(sent: Refused): boolean {
  return sent.status === 0 || sent.status === 408 || sent.status === 429 || sent.status >= 500;
}

/** True below a held page that says why and offers another try. An open sheet there would block that button, hidden or not. */
export const HeldForGood = createContext(false);

/**
 * Hides a page while the server hasn't said whose it is, and keeps what was typed in it. Someone else may have signed
 * in from another tab, so nothing of it is readable or usable until the same account is confirmed.
 */
export function HeldScreen({ held, onRetry, onClear, children }: { held: Held | null; onRetry: () => void; /** Drops what was typed, which would otherwise stop someone leaving. Left out by a page that shows nothing to type in. */ onClear?: () => void; children: ReactNode }) {
  const content = useRef<HTMLDivElement>(null), reason = useRef<HTMLParagraphElement>(null);
  const before = useRef<{ focus: HTMLElement | null; top: number } | null>(null);
  const [cleared, setCleared] = useState(false);
  const hidden = held !== null;
  if (!hidden && cleared) setCleared(false);
  useEffect(() => {
    // Straight away, not at the next render, so nothing is drawn for whoever came back.
    const hide = () => {
      const page = content.current;
      if (!page || page.hidden) return;
      const focus = document.activeElement;
      before.current = { focus: focus instanceof HTMLElement && page.contains(focus) ? focus : null, top: window.scrollY };
      page.hidden = true; page.inert = true;
    };
    window.addEventListener("terroir:session-changed", hide);
    return () => window.removeEventListener("terroir:session-changed", hide);
  }, []);
  const pressed = useRef(false);
  useLayoutEffect(() => {
    if (hidden) return;
    const was = before.current, asked = pressed.current;
    before.current = null; pressed.current = false;
    if (was && was.top > 0) window.scrollTo(0, was.top);
    // Focus goes back to where it was, unless the person has moved it since.
    if (document.activeElement && document.activeElement !== document.body) return;
    if (was?.focus?.isConnected) was.focus.focus({ preventScroll: true });
    else if (asked) content.current?.focus();
  }, [hidden]);
  return (
    <>
      {held ? (
        <div className="grid justify-items-start gap-md">
          {held.message === null
            ? <p role="status" className="text-control text-ink-soft">Checking your account…</p>
            : <p ref={reason} tabIndex={-1} role="alert" className="text-control text-risk-ink outline-none">{held.message}{onClear && !cleared ? " Anything you typed is still here." : ""}</p>}
          <PressButton onClick={() => { pressed.current = true; onRetry(); }}>Try again</PressButton>
          {onClear && held.message !== null && !cleared
            ? <PressButton onClick={() => { onClear(); setCleared(true); reason.current?.focus(); }}>Clear what I typed</PressButton> : null}
        </div>
      ) : null}
      <div ref={content} tabIndex={-1} hidden={hidden} inert={hidden} className="outline-none"><HeldForGood value={held !== null && held.message !== null}>{children}</HeldForGood></div>
    </>
  );
}
