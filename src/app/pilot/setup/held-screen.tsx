"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import type { Refused } from "./setup-api";

/** Why a page is held; a null message means it is being checked again. */
export type Held = { message: string | null };

/** A failure that may pass by itself. A refusal is an answer about this account, so nothing is held for it. */
export function mayPass(sent: Refused): boolean {
  return sent.status === 0 || sent.status === 408 || sent.status === 429 || sent.status >= 500;
}

/**
 * Hides a page while the server can't say whose it is, and keeps what was typed in it. Someone else may have signed
 * in from another tab, so nothing of it is readable or usable until the same account is confirmed.
 */
export function HeldScreen({ held, onRetry, children }: { held: Held | null; onRetry: () => void; children: ReactNode }) {
  const content = useRef<HTMLDivElement>(null);
  const pressed = useRef(false);
  const hidden = held !== null;
  useEffect(() => {
    if (hidden || !pressed.current) return;
    pressed.current = false;
    // The button that had the focus is gone.
    if (!document.activeElement || document.activeElement === document.body) content.current?.focus();
  }, [hidden]);
  return (
    <>
      {held ? (
        <div className="grid justify-items-start gap-md">
          {held.message === null
            ? <p role="status" className="text-control text-ink-soft">Checking your account…</p>
            : <p role="alert" className="text-control text-risk-ink">{held.message} Anything you typed is still here.</p>}
          <PressButton onClick={() => { pressed.current = true; onRetry(); }}>Try again</PressButton>
        </div>
      ) : null}
      <div ref={content} tabIndex={-1} hidden={hidden} inert={hidden} className="outline-none">{children}</div>
    </>
  );
}
