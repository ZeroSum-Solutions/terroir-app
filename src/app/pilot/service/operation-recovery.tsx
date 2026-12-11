"use client";

import { useEffect, useRef } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import type { PhysicalJournal } from "@/domains/custody/physical-recovery";
export function OperationRecovery({ journal, busy, blocked, notice, retry, abandon }: {
  journal: PhysicalJournal | null; busy: boolean; blocked: boolean; notice: string;
  retry: () => void; abandon: () => void;
}) {
  const status = useRef<HTMLParagraphElement>(null);
  useEffect(() => { if (busy) status.current?.focus(); }, [busy]);
  const pending = journal && journal.status !== "confirmed";
  return <section aria-label="Operation recovery" className="my-md rounded-card border border-edge bg-surface p-md">
    {journal ? <><p className="text-control font-medium">{journal.status === "confirmed" ? "Matching receipt retained" : journal.status === "stale" || journal.status === "conflict" ? "Rejected attempt needs review" : "Exact attempt retained"}</p><p className="mt-xs break-all text-control text-grey">Operation {journal.request.operationKey}</p></> : null}
    <p ref={status} tabIndex={-1} role="status" className="text-control text-ink-soft">{notice || "Each entry is saved on this browser before sending. If confirmation is interrupted, retry that saved entry."}</p>
    {pending ? <div className="mt-sm flex flex-wrap gap-sm"><PressButton busy={busy} disabled={busy || blocked} onClick={retry}>Check receipt / retry exact attempt</PressButton>{journal.status === "stale" || journal.status === "conflict" ? <PressButton disabled={busy || blocked} onClick={abandon}>Clear rejected attempt and refresh</PressButton> : null}</div> : null}
  </section>;
}
