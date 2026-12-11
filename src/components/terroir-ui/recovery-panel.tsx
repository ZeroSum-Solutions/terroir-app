"use client";

import { PressButton } from "./press-button";

export type RecoveryState = "draft" | "uncertain" | "saved" | "error";
const CONTENT = {
  draft: { title: "Count draft retained", body: "Resume where you left off. This draft has not changed stock.", action: "Resume sample count" },
  uncertain: { title: "Receipt needs checking", body: "An uncertain response does not mean failure. Check the original receipt before retrying.", action: "Check sample receipt" },
  saved: { title: "Sample receipt found", body: "The preview receipt matches this operation. No real stock was changed.", action: "Receipt checked" },
  error: { title: "Count needs review", body: "This sample count conflicts with its earlier snapshot. Keep the draft and review the difference.", action: "Review sample difference" },
} as const;

export function RecoveryPanel({ state, count, onResume }: { state: RecoveryState; count: number; onResume: () => void }) {
  const content = CONTENT[state];
  return (
    <section aria-label={content.title} className={`rounded-card border border-edge p-md ${state === "error" ? "bg-risk-wash" : "bg-surface"}`}>
      <p className="text-ledger text-grey">Sample recovery state</p>
      <h3 className="mt-xs font-serif text-subheading text-ink">{content.title}</h3>
      <p className="mt-xs text-control text-ink-soft">{content.body}</p>
      <p className="mt-sm text-control text-ink">Draft count: <span className="tabular-nums">{count}</span></p>
      <PressButton className="mt-sm" disabled={state === "saved"} onClick={onResume}>{content.action}</PressButton>
    </section>
  );
}
