"use client";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { PhysicalRequest } from "@/domains/custody/physical-request";
import type { SentRecord } from "@/domains/custody/service-sent";
import { UNREADABLE_SENT } from "./write-off-words";

/** Entries sent earlier, or from another tab, that the last-entry card no longer holds. Each can be checked with its exact request. */
export function UnansweredEntries({ orphans, words, unreadable, disabled, checkDisabled, onCheck, onClear }: {
  orphans: SentRecord[]; words: (record: SentRecord) => string; unreadable: boolean; disabled: boolean; checkDisabled: boolean;
  onCheck: (request: PhysicalRequest) => void; onClear: () => void;
}) {
  if (!orphans.length && !unreadable) return null;
  return <section aria-label="Sent without an answer" className="my-md space-y-sm rounded-card border border-risk-ink bg-surface p-md">
    <h3 className="font-serif text-subheading">Sent without an answer</h3>
    {orphans.map(record => <div key={record.request.operationKey} className="space-y-sm">
      <p className="break-words text-control font-medium">{words(record)}</p>
      <p className="text-control text-ink-soft">This may already be recorded, so don’t enter it again. Check it: it won’t be recorded twice.</p>
      <PressButton tone="primary" disabled={checkDisabled} onClick={() => onCheck(record.request)}>Check this entry</PressButton>
    </div>)}
    {unreadable ? <div className="space-y-sm"><p className="text-control text-risk-ink">{UNREADABLE_SENT}</p>
      <PressButton disabled={disabled} onClick={onClear}>Clear the unreadable copy</PressButton></div> : null}
  </section>;
}
