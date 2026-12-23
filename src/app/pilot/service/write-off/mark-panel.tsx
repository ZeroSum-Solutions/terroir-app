"use client";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { SentRecord } from "@/domains/custody/service-sent";
import { BottleActionPanel } from "../bottle-action-panel";
import { COMP_PRESS, markWords } from "./write-off-words";

/** A recorded pour that still has to be marked, or left as an ordinary one. It says only what was confirmed, never what a form says now. */
export function MarkPanel({ record, stage, bottleName, sending, next, blocker, canLeave, onMark, onLeave }: {
  record: SentRecord; stage: "unsent" | "waiting" | "refused"; /** Shown when the panel isn't on the bottle's own card. */ bottleName?: string;
  sending: boolean; /** Goes by itself once stock has reloaded. */ next: boolean; blocker: string | null; canLeave: boolean; onMark: () => void; onLeave: () => void;
}) {
  const { request, mark } = record;
  if (!mark || request.action !== "service" || request.command.kind !== "pour") return null;
  const who = markWords(mark);
  return <BottleActionPanel label="On the house" bottleId={request.command.bottleId}>
    <div className="space-y-sm">
      <p className="break-words text-control font-medium">The pour of {request.command.amountMl} ml{bottleName ? ` from ${bottleName}` : ""} is recorded.</p>
      <p className="break-words text-control text-ink-soft">{sending ? `Marking it as on the house (${who})…`
        : stage === "waiting" ? `We couldn’t confirm it was marked as on the house (${who}). Use “Check and send again” above: it won’t be marked twice. Don’t enter the pour again.`
        : stage === "refused" ? `This didn’t mark it as on the house (${who}). It may have been undone, matched to a sale, or already marked by someone else. Use “Discard and reload stock” above. Don’t enter the pour again.`
        : next ? `Stock is reloading. Then it’s marked as on the house (${who}).`
        : `It isn’t marked as on the house yet (${who}). ${blocker ?? COMP_PRESS}`}</p>
      {stage === "unsent" && !sending ? <div className="flex flex-wrap gap-sm">
        <PressButton tone="primary" disabled={!!blocker || next} onClick={onMark}>Mark as on the house</PressButton>
        <PressButton disabled={!canLeave} onClick={onLeave}>Leave as an ordinary pour</PressButton>
      </div> : null}
    </div>
  </BottleActionPanel>;
}
