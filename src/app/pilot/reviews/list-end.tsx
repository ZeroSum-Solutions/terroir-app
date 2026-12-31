"use client";

import { useEffect, useRef } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { RISK_NOTICE } from "../people/form-parts";
import type { ReviewsList } from "./use-reviews";

/** Under a list: the button for the rest of it, or why something of it didn't come. `onMore` runs once the rest is there. */
export function ListEnd({ list: { task, problem, more, again }, hasMore, words, onMore }: { list: ReviewsList; hasMore: boolean; words: string; onMore: () => void }) {
  const alert = useRef<HTMLParagraphElement>(null), pressed = useRef(false);
  // The button that was pressed is gone, so they go on at the words.
  useEffect(() => { if (!problem) return; if (pressed.current) alert.current?.focus(); pressed.current = false; }, [problem]);
  async function show() { pressed.current = true; if (await more()) { pressed.current = false; onMore(); } }
  async function retry() { pressed.current = true; if (await again()) pressed.current = false; }
  if (problem) {
    return (
      <div className="grid justify-items-start gap-sm">
        <p ref={alert} tabIndex={-1} role="alert" className={`${RISK_NOTICE} outline-none`}>{problem.words}</p>
        <PressButton onClick={() => void (problem.task === "more" ? show() : retry())}>Try again</PressButton>
      </div>
    );
  }
  return hasMore ? <PressButton className="justify-self-start" busy={task === "more"} disabled={task !== null} onClick={() => void show()}>{words}</PressButton> : null;
}
