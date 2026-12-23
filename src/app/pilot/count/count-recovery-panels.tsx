import { PressButton } from "@/components/terroir-ui/press-button";
import type { CountForm } from "@/domains/custody/count-form";
import type { PhysicalRequest } from "@/domains/custody/physical-request";
import type { RefusedCount } from "./count-close";
import { countLines } from "./count-progress";
import { plural, shortRef } from "../service/service-words";

type CountRequest = Extract<PhysicalRequest, { action: "count" }>;

/** Shown when the copy of a different count kept on this device can't be checked. Everything else waits for it. */
export function ArchiveBlockedPanel({ onRetry }: { onRetry: () => void }) {
  return <section aria-label="Other saved count can’t be checked" className="space-y-sm rounded-card border border-risk-ink p-md"><p role="alert" className="text-control text-risk-ink">Another set of numbers for this count is saved on this device, and it couldn’t be checked. Until it can, nothing in this count can be ticked, sent or cleared. Nothing was changed.</p><PressButton onClick={onRetry}>Check the other saved numbers again</PressButton></section>;
}

function SentNumbers({ attempt }: { attempt: CountRequest }) {
  return <>{attempt.command.entries.map(entry=><p key={entry.bottleId} className="break-words">Open bottle, ref {shortRef(entry.bottleId)}: {entry.targetRemainingMl} ml (expected {entry.expectedRemainingMl} ml)</p>)}{attempt.command.sealedEntries.map(entry=><p key={`${entry.lotId}:${entry.custodyLocationId}`} className="break-words">Sealed bottles, ref {shortRef(entry.lotId)} in place ref {shortRef(entry.custodyLocationId)}: {plural(entry.targetPackages, "bottle")} (expected {entry.expectedPackages})</p>)}</>;
}

/** A sent count whose numbers are no longer on screen, for example because another tab closed it. Its answer is still needed. */
export function SentCountPanel({ attempt }: { attempt: CountRequest }) {
  return <section aria-label="Sent count" className="space-y-sm rounded-card border border-risk-ink p-md"><p role="status" className="text-control text-risk-ink">A count was sent from this device, and it isn’t known yet whether it was recorded. Its numbers can’t be changed any more. “Check and send again” finds out. If it wasn’t recorded, it’s then recorded with the numbers below.</p><details className="text-control"><summary className="min-h-11 focus-ring">See the numbers that were sent</summary><SentNumbers attempt={attempt} /></details></section>;
}

/** A recorded count whose part of the plan couldn't be marked as done. Without this the part would stay in progress with nothing to press. */
export function PlanBehindPanel({ onRetry }: { onRetry: () => void }) {
  return <section aria-label="Count plan not updated" className="space-y-sm rounded-card border border-risk-ink p-md"><p role="status" className="text-control text-risk-ink">This count was recorded, but the count plan on this device couldn’t be updated, so its part still shows as in progress. The next part can start once the plan is updated.</p><PressButton onClick={onRetry}>Update the count plan</PressButton></section>;
}

/** The count that was sent differs from the numbers on screen. Both are kept; this restores the sent one for checking. */
export function FrozenAttemptPanel({ attempt, disabled, onRecover }: { attempt: CountRequest; disabled: boolean; onRecover: () => void }) {
  return <section aria-label="Sent numbers differ" className="space-y-sm rounded-card border border-risk-ink p-md"><p role="status" className="text-control text-risk-ink">The numbers already sent for this count are different from the numbers on screen, so the screen ones can’t be sent or shown as recorded. Both sets are saved.</p><details className="text-control"><summary className="min-h-11 focus-ring">See the numbers that were sent</summary><SentNumbers attempt={attempt} /></details><PressButton disabled={disabled} onClick={onRecover}>Bring back the sent numbers to check</PressButton></section>;
}

/** Read-only view of a different set of numbers kept on this device. */
export function ConflictingObservations({ form, title = "Other numbers saved on this device", label = "Other saved numbers" }: { form: CountForm; title?: string; label?: string }) {
  return <details aria-label={label} className="rounded-card border border-rule p-md text-control"><summary className="min-h-11 focus-ring">{title}</summary>{countLines(form,{}).map(line=><p key={line.key} className="break-words">{line.wine} at {line.location}, ref {shortRef(line.id)}: {line.value} {line.kind==="bottle"?"ml":"sealed"}</p>)}</details>;
}

/** The last refused count that was discarded. Only that one is kept, so the words say which it is. */
export function RefusedNumbers({ refused }: { refused: RefusedCount }) {
  const title = "Numbers from the last count that wasn’t recorded", label = "Numbers not recorded";
  if ("form" in refused) return <ConflictingObservations form={refused.form} title={title} label={label} />;
  return <details aria-label={label} className="rounded-card border border-rule p-md text-control"><summary className="min-h-11 focus-ring">{title}</summary><SentNumbers attempt={refused.sent} /></details>;
}
