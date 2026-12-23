"use client";

import { useEffect, useRef } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import type { PhysicalJournal } from "@/domains/custody/physical-recovery";
import { COMP_HEADING } from "./write-off/write-off-words";

function heading(journal: PhysicalJournal): string {
  if (journal.clearing) return "Not fully cleared yet";
  const rejected = journal.status === "stale" || journal.status === "conflict";
  if (journal.request.action === "comp") return COMP_HEADING[journal.status === "confirmed" ? "confirmed" : rejected ? "refused" : "waiting"];
  if (journal.status === "confirmed") return journal.request.action === "begin_count" ? "Count started" : journal.request.action === "materialize" ? "Bottles set up" : "Recorded";
  if (journal.status === "stale") return "Not recorded: stock changed first";
  if (journal.status === "conflict") return "Not recorded: this entry was refused";
  return "Waiting for confirmation";
}

/** What happened to the last entry sent from this device, with the only safe next steps. Empty while nothing needs attention. */
export function OperationRecovery({ journal, summary = "", asked = "", busy, blocked, retryBlocked = false, saidBelow, focusAfter, notice, retry, abandon, finish }: {
  journal: PhysicalJournal | null; /** What a recorded entry did. */ summary?: string; /** What an entry that isn’t recorded, or isn’t known to be, asks for. */ asked?: string; busy: boolean; blocked: boolean; retryBlocked?: boolean; saidBelow?: string; /** Ids to return focus to once an entry is confirmed, the first that is on the page. */ focusAfter?: string[]; notice: string;
  retry: () => void; abandon: () => void; /** Finishes clearing an entry that was let go. */ finish?: () => void;
}) {
  const status = useRef<HTMLParagraphElement>(null);
  const card = useRef<HTMLElement>(null);
  const wasBusy = useRef(false);
  const pending = !!journal && journal.status !== "confirmed";
  // A pour, waste, write-off or undo is entered on a bottle further down, and its card there says what happened. The page
  // stays at that bottle and comes up here only when the entry was not confirmed and needs a next step.
  const stays = journal?.request.action === "write_off" || journal?.request.action === "comp"
    || journal?.request.action === "service" && ["pour", "waste", "undo"].includes(journal.request.command.kind);
  useEffect(() => {
    if (busy && !wasBusy.current) status.current?.focus({ preventScroll: stays });
    else if (!busy && wasBusy.current && stays && (pending || blocked)) card.current?.scrollIntoView?.({ block: "nearest" });
    wasBusy.current = busy;
  }, [busy, stays, pending, blocked]);
  // The screen's own card, named by the id of its heading, already shows this outcome, so it is only announced here.
  const quiet = !!saidBelow && !busy && !blocked && journal?.status === "confirmed";
  useEffect(() => {
    if (quiet && saidBelow && document.activeElement === status.current) document.getElementById(saidBelow)?.focus();
  }, [quiet, saidBelow]);
  // The bottle the entry was made on is where the page stayed, so focus goes back there. Anything unconfirmed keeps it here.
  const done = !quiet && stays && !busy && !blocked && journal?.status === "confirmed" ? focusAfter?.join(" ") : undefined;
  useEffect(() => {
    if (!done || document.activeElement !== status.current) return;
    done.split(" ").map(name => document.getElementById(name)).find(Boolean)?.focus({ preventScroll: true });
  }, [done]);
  const rejected = journal?.status === "stale" || journal?.status === "conflict";
  const visible = !!journal || !!notice;
  const title = journal ? heading(journal) : "";
  const said = journal?.status === "confirmed" && summary && ["", "Recorded.", "Already recorded."].includes(notice)
    ? `${summary}. ${notice || "Recorded."}` : notice;
  return <section ref={card} aria-label="Last entry" className={quiet ? "sr-only" : visible ? `my-md rounded-card border bg-surface p-md ${pending ? "border-risk-ink" : "border-rule shadow-card"}` : ""}>
    {title && said === notice && !notice.startsWith(title) ? <p className="text-control font-medium">{title}</p> : null}
    {pending && asked ? <p className="break-words text-control">{asked}</p> : null}
    <p ref={status} tabIndex={-1} role="status" className={`rounded-sm text-control focus-ring ${said === notice ? "text-ink-soft" : "font-medium"}`}>{said}</p>
    {pending ? <div className="mt-sm flex flex-wrap gap-sm">
      {journal.clearing ? <PressButton disabled={busy || blocked} onClick={() => { status.current?.focus(); finish?.(); }}>Finish clearing</PressButton> : rejected ? <PressButton disabled={busy || blocked} onClick={() => { status.current?.focus(); abandon(); }}>Discard and reload stock</PressButton>
        : <PressButton tone="primary" busy={busy} disabled={busy || blocked || retryBlocked} onClick={retry}>Check and send again</PressButton>}
    </div> : null}
  </section>;
}
