"use client";

import { useEffect, useRef } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { RefusedLine } from "../people/form-parts";
import { focusIsFree } from "../people/use-focus-trail";
import type { FeedSender } from "./use-feed-command";
import type { Writing } from "./use-writing";

/** The end of a form that sends words: why it didn't work, and the button. After a lost answer, two ways on. */
export function SendRow({ writing, sender, page, name, doing, where, onAgain }: {
  writing: Writing; sender: FeedSender;
  /** Where to come back to after signing in again. */
  page: string;
  name: string; doing: string;
  /** Where the first try would be, in a sentence. */
  where: string; onAgain: () => void;
}) {
  const { stuck, refused, isSending } = writing;
  const part = useRef<HTMLDivElement>(null), wasSending = useRef(false);
  // The button that was pressed lost the focus while it was sending.
  useEffect(() => { if (refused) part.current?.focus(); }, [refused]);
  useEffect(() => {
    if (wasSending.current && !isSending && focusIsFree()) part.current?.focus();
    wasSending.current = isSending;
  }, [isSending]);
  return (
    <div ref={part} tabIndex={-1} className="grid justify-items-start gap-sm outline-none">
      {refused ? <RefusedLine refused={refused} page={page} /> : null}
      {stuck ? (
        <>
          <p className="text-control text-ink-soft">If you change it, the first try may still have been saved. Then it shows {where}, and you can delete it there.</p>
          <div className="flex flex-wrap gap-xs">
            <PressButton type="button" tone="primary" busy={isSending} disabled={sender.busy} onClick={onAgain}>{isSending ? doing : "Try again"}</PressButton>
            <PressButton type="button" disabled={sender.busy} onClick={writing.change}>Change it</PressButton>
          </div>
        </>
      ) : <PressButton type="submit" tone="primary" busy={isSending} disabled={sender.busy}>{isSending ? doing : name}</PressButton>}
    </div>
  );
}
