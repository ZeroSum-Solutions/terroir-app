"use client";
import { PressButton } from "@/components/terroir-ui/press-button";
import type { PosRecovery } from "@/domains/pilot/pos/recovery";
import { readInstant } from "@/lib/pilot/local-datetime";
import { readableTime, shortRef } from "../service/service-words";
import { SALE_KIND_WORDS, type SaleDraft } from "./pos-sale-fields";

/** Sales details on screen that this device hasn't kept, and what it holds instead when another tab changed them. */
export type UnsavedSale = { draft: SaleDraft; other: PosRecovery | null; /** Going back to what is saved was tried, and it can't be read. */ unreadable?: true };
export const MAY_BE_SENT = "What this device kept may include a sale that was already sent. Check your sales records before you enter a sale again.";

const FIELDS: readonly [keyof SaleDraft, string][] = [
  ["packageId", "Wine and bottle size"], ["sourceEventId", "Till record number"], ["occurredAt", "When it happened"], ["quantityMl", "ml sold"],
  ["financialStatus", "Type of record"], ["sourceRevision", "Till record version"], ["sourceRef", "Where it came from"],
  ["observationId", "Sale to match"], ["physicalEventId", "Pour to match"],
];
function words(field: keyof SaleDraft, draft: SaleDraft, names: ReadonlyMap<string, string>): string {
  const value = draft[field];
  if (!value) return "empty";
  if (field === "packageId") return names.get(value) ?? "a wine no longer on the list";
  if (field === "financialStatus") return SALE_KIND_WORDS[draft.financialStatus];
  if (field === "occurredAt") return Number.isNaN(readInstant(value)) ? value : readableTime(new Date(readInstant(value)).toISOString());
  return field === "observationId" || field === "physicalEventId" ? `ref ${shortRef(value)}` : value;
}

/** Nothing can be sent while this shows, so what a person confirms is always what this device holds. */
export function PosSavedEdits({ unsaved, names, onRetry, onUseSaved, onKeepMine, onUseOther, onDrop }: {
  unsaved: UnsavedSale; names: ReadonlyMap<string, string>; onRetry: () => void; onUseSaved: () => void; onKeepMine: () => void; onUseOther: () => void; onDrop: () => void;
}) {
  const { draft, other } = unsaved;
  if (!other) return <div role="alert" className="space-y-xs text-control">
    <p>This device couldn’t save your last change. It is still on screen, but nothing can be sent until you save it or go back to what is saved.</p>
    <div className="flex flex-wrap gap-sm">
      <PressButton onClick={onRetry}>Try saving sales edits again</PressButton>
      <PressButton tone="secondary" onClick={onUseSaved}>Use what is saved</PressButton>
    </div>
    {unsaved.unreadable && <>
      <p>What is saved can’t be read now. You can drop your last change so that sales edits don’t keep you on this page. That change may be lost. Dropping it doesn’t change the saved record.</p>
      <p>{MAY_BE_SENT}</p>
      <PressButton tone="secondary" onClick={onDrop}>Drop my last change</PressButton>
    </>}
  </div>;
  const differences = FIELDS.filter(([field]) => draft[field] !== other.draft[field]);
  return <div role="alert" className="space-y-xs rounded-card border border-rule p-sm text-control">
    <p>These sales details were also changed in another tab. Nothing has been replaced. Choose which ones to keep.</p>
    {differences.length > 0 && <ul className="list-disc space-y-xs pl-md">{differences.map(([field, label]) => <li key={field} className="break-words">{label}: {words(field, draft, names)} here, {words(field, other.draft, names)} in the other tab</li>)}</ul>}
    {other.journal?.status === "uncertain" && <p>The other tab also sent a sales record that isn’t confirmed yet. It is kept whichever you choose.</p>}
    <div className="flex flex-wrap gap-sm">
      <PressButton onClick={onKeepMine}>Keep the details here</PressButton>
      <PressButton tone="secondary" onClick={onUseOther}>Use the details from the other tab</PressButton>
    </div>
  </div>;
}
