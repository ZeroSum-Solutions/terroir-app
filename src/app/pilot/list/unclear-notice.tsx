"use client";

import { useState } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { CARD, useAnswerGuard, useLeaveGuard } from "../setup/setup-api";
import { sendKept, type Kept, type Outcome } from "./pending";

/** A change whose answer never came. Nothing else can be changed until it is known whether this one was saved. */
export function UnclearNotice({ kept, onAnswer }: { kept: Kept; onAnswer: (outcome: Exclude<Outcome, { state: "unclear" }>) => void }) {
  const [busy, setBusy] = useState(false);
  const [tried, setTried] = useState(false);
  const answerGuard = useAnswerGuard();
  useLeaveGuard(true);
  async function again() {
    const current = answerGuard();
    setBusy(true);
    const outcome = await sendKept(kept, { again: true });
    if (!current()) return;
    setBusy(false);
    setTried(true);
    if (outcome.state !== "unclear") onAnswer(outcome);
  }
  return (
    <section className={CARD} aria-label="A change without an answer">
      <p role="alert" className="text-control break-words">We couldn&apos;t confirm whether this was saved: {kept.words}</p>
      <p className="mt-xs text-control text-ink-soft">Send it again to find out: nothing is saved twice. You can make other changes after that.</p>
      {tried && !busy ? <p role="status" className="mt-xs text-control text-risk-ink">There is still no clear answer. Check the connection and try again in a moment.</p> : null}
      <PressButton className="mt-md" tone="primary" busy={busy} onClick={() => void again()}>{busy ? "Sending…" : "Send it again"}</PressButton>
    </section>
  );
}
