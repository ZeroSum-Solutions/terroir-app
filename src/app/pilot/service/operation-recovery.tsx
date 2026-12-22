"use client";

import { useEffect, useRef } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import type { PhysicalJournal } from "@/domains/custody/physical-recovery";

function heading(journal: PhysicalJournal): string {
  if (journal.status === "confirmed") return journal.request.action === "begin_count" ? "Count started" : journal.request.action === "materialize" ? "Bottles set up" : "Recorded";
  if (journal.status === "stale") return "Not recorded: stock changed first";
  if (journal.status === "conflict") return "Not recorded: this entry was refused";
  return "Waiting for confirmation";
}

/** What happened to the last entry sent from this device, with the only safe next steps. Empty while nothing needs attention. */
export function OperationRecovery({ journal, busy, blocked, retryBlocked = false, notice, retry, abandon }: {
  journal: PhysicalJournal | null; busy: boolean; blocked: boolean; retryBlocked?: boolean; notice: string;
  retry: () => void; abandon: () => void;
}) {
  const status = useRef<HTMLParagraphElement>(null);
  useEffect(() => { if (busy) status.current?.focus(); }, [busy]);
  const pending = journal && journal.status !== "confirmed";
  const rejected = journal?.status === "stale" || journal?.status === "conflict";
  const visible = !!journal || !!notice;
  return <section aria-label="Last entry" className={visible ? `my-md rounded-card border bg-surface p-md ${pending ? "border-risk-ink" : "border-rule shadow-card"}` : ""}>
    {journal ? <p className="text-control font-medium">{heading(journal)}</p> : null}
    <p ref={status} tabIndex={-1} role="status" className="text-control text-ink-soft">{notice}</p>
    {pending ? <div className="mt-sm flex flex-wrap gap-sm">
      {rejected ? <PressButton disabled={busy || blocked} onClick={abandon}>Discard and reload stock</PressButton>
        : <PressButton tone="primary" busy={busy} disabled={busy || blocked || retryBlocked} onClick={retry}>Check and send again</PressButton>}
    </div> : null}
  </section>;
}
