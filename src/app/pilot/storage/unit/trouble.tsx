"use client";

import { useEffect, useRef } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { Refused } from "../storage-api";

/** Why a change was not saved, or may not have been. `onAgain` sends exactly the same again, for when nobody knows. `check` grows when the page is shown again. */
export function Trouble({ problem, check, onAgain, onLook }: { problem: Refused; check: number; onAgain: (() => void) | null; onLook: () => void }) {
  const answer = useRef<HTMLParagraphElement>(null);
  const told = useRef<Refused | null>(null);
  // The button that was pressed was off while it was sent, so the answer takes the focus. What is hidden takes none, so then it waits.
  // A link is not off meanwhile. Who went on to one stays there, and hears the alert.
  useEffect(() => {
    if (told.current === problem || !answer.current || answer.current.closest("[hidden], dialog:not([open])")) return;
    told.current = problem;
    if (!document.activeElement?.matches("a[href]")) answer.current.focus();
  }, [problem, check]);
  return (
    <div className="grid justify-items-start gap-sm rounded-md bg-risk-wash p-sm text-control text-risk-ink">
      <p ref={answer} tabIndex={-1} role="alert" data-why="" className="outline-none">{problem.words}</p>
      <div className="flex flex-wrap gap-sm">
        {onAgain ? <PressButton size="sm" onClick={onAgain}>Send again</PressButton> : null}
        <PressButton size="sm" onClick={onLook}>See what is saved</PressButton>
      </div>
    </div>
  );
}
