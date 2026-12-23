"use client";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { BottleForm } from "@/domains/custody/service-form";
import { BottleActionPanel } from "../bottle-action-panel";
import type { CompStage } from "./entry-state";
import { COMP_WORD } from "./write-off-words";

/** In place of the entry form while a recorded pour still has to be marked, or left as an ordinary one. */
export function CompStatus({ entry, stage, sending, stale, disabled, onMark, onLeave }: {
  entry: BottleForm; stage: Exclude<CompStage, "with-pour" | "saved">; sending: boolean; stale: boolean; disabled: boolean; onMark: () => void; onLeave: () => void;
}) {
  const { comp, bottle, amount } = entry;
  const who = comp ? `${COMP_WORD[comp.reason]}${comp.note.trim() ? `: ${comp.note.trim()}` : ""}` : "";
  return <BottleActionPanel label="On the house" bottleId={bottle.bottleId}>
    <div className="space-y-sm">
      <p className="text-control font-medium">The pour of {amount} ml is recorded.</p>
      <p className="break-words text-control text-ink-soft">{sending ? "Marking it as on the house…"
        : stage === "unsent" ? `It isn’t marked as on the house yet (${who}).${stale ? " Refresh stock above to finish." : ""}`
        : stage === "waiting" ? "We couldn’t confirm it was marked as on the house. Use “Check and send again” above: it won’t be marked twice. Don’t enter the pour again."
        : "This didn’t mark it as on the house. It may have been undone, or already marked by someone else. Use “Discard and reload stock” above. Don’t enter the pour again."}</p>
      {stage === "unsent" && !sending ? <div className="flex flex-wrap gap-sm">
        <PressButton tone="primary" disabled={disabled} onClick={onMark}>Mark as on the house</PressButton>
        <PressButton disabled={disabled} onClick={onLeave}>Leave as an ordinary pour</PressButton>
      </div> : null}
    </div>
  </BottleActionPanel>;
}
