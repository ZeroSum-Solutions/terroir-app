"use client";

import { useEffect, useRef } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { Refused } from "../storage-api";

/** Why a change was not saved, or may not have been. `onAgain` sends exactly the same again, for when nobody knows. */
export function Trouble({ problem, onAgain, onLook }: { problem: Refused; onAgain: (() => void) | null; onLook: () => void }) {
  const answer = useRef<HTMLParagraphElement>(null);
  // The button that was pressed was off while it was sent, so the answer takes the focus.
  useEffect(() => { answer.current?.focus(); }, [problem]);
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
