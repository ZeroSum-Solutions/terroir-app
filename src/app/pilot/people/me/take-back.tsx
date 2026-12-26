"use client";

import { useEffect, useRef, useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { CARD, useLeaveGuardWithWords, useOnClear } from "../../setup/setup-api";
import { RISK_NOTICE } from "../form-parts";
import type { Part } from "./use-answers";

/**
 * Takes back the agreement to the member terms, after a second press. The page shows it for as long as the agreement stands, and
 * the card that asks for it again takes over from there.
 */
export function TakeBack({ cleared, sending, open, why, onSend, onHush }: Part & { cleared: number }) {
  const [asking, setAsking] = useState(false);
  const group = useRef<HTMLDivElement>(null), opener = useRef<HTMLButtonElement>(null), wasAsking = useRef(false);
  const own = sending === "this";
  const held = useLeaveGuardWithWords(own, "Your answer is still being saved. Wait a moment, then leave.");
  const fold = () => { setAsking(false); onHush(); };
  useOnClear(cleared, fold);
  useEffect(() => {
    if (asking) group.current?.focus(); else if (wasAsking.current) opener.current?.focus();
    wasAsking.current = asking;
  }, [asking]);

  async function takeBack() {
    // The button loses the focus while it is busy, and the words are above the buttons to try again with.
    if (!await onSend() && document.activeElement === document.body) group.current?.focus();
  }

  const words = why ? <p role="alert" className={RISK_NOTICE}>{why}</p> : null;
  return (
    <section aria-labelledby="take-back" tabIndex={-1} className={`${CARD} grid gap-sm text-control outline-none`}>
      <h2 id="take-back" className="font-serif text-subheading">Take back your agreement</h2>
      <p>Nobody else will see your profile or what you shared, except moderators for something that was reported. You can&apos;t share anything new.</p>
      <p>You keep your account and your bottles. Agreeing again brings it all back.</p>
      {held}
      {asking ? (
        <div ref={group} tabIndex={-1} role="group" aria-label="Take back your agreement" className="grid gap-sm rounded-card border border-risk-ink bg-risk-wash p-md focus-ring">
          {words ?? <p>Take back your agreement to the member terms?</p>}
          <div className="flex flex-wrap gap-xs">
            <PressButton tone="danger" busy={own} disabled={sending !== null} onClick={() => void takeBack()}>{own ? "Saving…" : "Yes, take it back"}</PressButton>
            {/* Once a yes to this was sent, nobody can promise that the agreement still stands. */}
            <PressButton disabled={sending !== null} onClick={fold}>{open ? "Not now" : "Keep my agreement"}</PressButton>
          </div>
        </div>
      ) : (
        <>
          {words}
          <PressButton ref={opener} disabled={sending !== null} className="justify-self-start" onClick={() => setAsking(true)}>Take back my agreement</PressButton>
        </>
      )}
    </section>
  );
}
