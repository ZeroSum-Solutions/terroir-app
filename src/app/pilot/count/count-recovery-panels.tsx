import { PressButton } from "@/components/terroir-ui/press-button";
import type { CountForm } from "@/domains/custody/count-form";
import type { PhysicalRequest } from "@/domains/custody/physical-request";
import { countLines } from "./count-progress";

type CountRequest = Extract<PhysicalRequest, { action: "count" }>;

/** Shown when the copy of a different count kept on this device can't be checked. Everything else waits for it. */
export function ArchiveBlockedPanel({ onRetry }: { onRetry: () => void }) {
  return <section aria-label="Preserved count observations unavailable" className="space-y-sm rounded-card border border-risk-ink p-md"><p role="alert" className="text-control text-risk-ink">Preserved observations could not be verified. Review, retry, clearing and new cutoffs are blocked. The retained bytes remain unchanged.</p><PressButton onClick={onRetry}>Retry reading preserved observations</PressButton></section>;
}

/** The count that was sent differs from the numbers on screen. Both are kept; this restores the sent one for checking. */
export function FrozenAttemptPanel({ attempt, disabled, onRecover }: { attempt: CountRequest; disabled: boolean; onRecover: () => void }) {
  return <section aria-label="Frozen count attempt differs" className="space-y-sm rounded-card border border-risk-ink p-md"><p role="status" className="text-control text-risk-ink">The frozen count attempt differs from these retained observations. No retry or recorded label can use this form. Both versions remain saved.</p><details className="text-control"><summary className="min-h-11 focus-ring">Review original frozen count values</summary>{attempt.command.entries.map(entry=><p key={entry.bottleId} className="break-all">Bottle {entry.bottleId}: {entry.targetRemainingMl} ml · expected {entry.expectedRemainingMl} ml · version {entry.expectedVersion}</p>)}{attempt.command.sealedEntries.map(entry=><p key={`${entry.lotId}:${entry.custodyLocationId}`} className="break-all">Lot {entry.lotId} · location {entry.custodyLocationId}: {entry.targetPackages} packages · expected {entry.expectedPackages} · posting version {entry.expectedPostingVersion}</p>)}</details><PressButton disabled={disabled} onClick={onRecover}>Preserve this form and review frozen attempt</PressButton></section>;
}

/** Read-only view of a different set of numbers kept on this device. */
export function ConflictingObservations({ form }: { form: CountForm }) {
  return <details aria-label="Preserved different count observations" className="rounded-card border border-edge p-md text-control"><summary className="min-h-11 focus-ring">Different observations preserved on this browser</summary>{countLines(form,{}).map(line=><p key={line.key} className="break-all">{line.kind==="bottle"?"Bottle":"Lot"} {line.id}{line.locationId?` · location ${line.locationId}`:""}: {line.value} {line.kind==="bottle"?"ml":"packages"}</p>)}</details>;
}
