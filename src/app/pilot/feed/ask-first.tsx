"use client";

import { useEffect, useRef, useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { RISK_NOTICE } from "../people/form-parts";
import type { Outcome } from "./use-feed-command";

/** A button for something that can't be taken back. It asks once more in its own place, and says there why it didn't work. */
export function AskFirst({ name, label, ask, yes, keep, busy, sending, onYes }: {
  /** `name` is on the button. `label` also says which one it is, for someone who only hears it. */
  name: string; label: string; ask: string; yes: string; keep: string;
  /** Something is being sent on this page. `sending`: it is this. */
  busy: boolean; sending: boolean;
  onYes: () => Promise<Outcome | null>;
}) {
  const [asking, setAsking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const group = useRef<HTMLDivElement>(null), opener = useRef<HTMLButtonElement>(null), wasAsking = useRef(false);
  useEffect(() => {
    if (asking) group.current?.focus(); else if (wasAsking.current) opener.current?.focus();
    wasAsking.current = asking;
  }, [asking]);
  // The button that was pressed lost the focus while it was sending.
  useEffect(() => { if (problem !== null) group.current?.focus(); }, [problem]);

  async function press() {
    setProblem(null);
    const outcome = await onYes();
    if (outcome && !outcome.ok) setProblem(outcome.message);
  }
  if (!asking) return <PressButton ref={opener} size="sm" disabled={busy} aria-label={label} onClick={() => { setProblem(null); setAsking(true); }}>{name}</PressButton>;
  return (
    <div ref={group} tabIndex={-1} role="group" aria-label={label} className="grid w-full gap-sm rounded-card border border-risk-ink bg-risk-wash p-md text-control focus-ring">
      <p>{ask}</p>
      {problem ? <p role="alert" className={RISK_NOTICE}>{problem}</p> : null}
      <div className="flex flex-wrap gap-xs">
        <PressButton size="sm" tone="danger" busy={sending} disabled={busy} onClick={() => void press()}>{sending ? "Deleting…" : yes}</PressButton>
        <PressButton size="sm" disabled={busy} onClick={() => setAsking(false)}>{keep}</PressButton>
      </div>
    </div>
  );
}
