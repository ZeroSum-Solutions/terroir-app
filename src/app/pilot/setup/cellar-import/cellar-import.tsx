"use client";

import { useEffect, useRef, useState } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { cn } from "@/lib/utils";
import { useLeaveGuardWithWords, useOnClear } from "../setup-api";
import { CellarReview } from "./cellar-review";
import { SaveProgress } from "./save-progress";
import { counted } from "./review-words";
import { useCellarImport } from "./use-cellar-import";

const hasFiles = (event: DragEvent) => event.dataTransfer?.types.includes("Files") ?? false;

/**
 * Takes a file dropped anywhere on the page, so nobody has to aim. A browser opens a file that a page doesn't take, which would
 * throw away what is on the screen, so a drop is stopped even while no file can be taken.
 */
function useFileDrop(take: ((file: File) => void) | null): boolean {
  const [over, setOver] = useState(false);
  const handler = useRef(take);
  useEffect(() => { handler.current = take; });
  useEffect(() => {
    let depth = 0;
    const enter = (event: DragEvent) => { if (hasFiles(event)) { depth += 1; setOver(true); } };
    const leave = (event: DragEvent) => { if (hasFiles(event)) { depth = Math.max(0, depth - 1); if (depth === 0) setOver(false); } };
    const move = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = handler.current ? "copy" : "none";
    };
    const drop = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      depth = 0;
      setOver(false);
      const file = event.dataTransfer?.files[0];
      if (file) handler.current?.(file);
    };
    const listeners = { dragenter: enter, dragleave: leave, dragover: move, drop } as const;
    for (const [name, listener] of Object.entries(listeners)) window.addEventListener(name, listener as EventListener);
    return () => { for (const [name, listener] of Object.entries(listeners)) window.removeEventListener(name, listener as EventListener); };
  }, []);
  return over && take !== null;
}

export function CellarImport({ account, businessId, venueId, venueName, listedWines, cleared, onSaved, onUnfinished }: {
  account: string; businessId: string; venueId: string; venueName: string; listedWines: number; cleared: number; onSaved: () => void;
  /** True while a save is on its way or stopped halfway: another venue must not take the place of this one. */
  onUnfinished?: (unfinished: boolean) => void;
}) {
  const { step, take, rename, chooseCurrency, save, reopen, clear } = useCellarImport({ account, businessId, venueId, onSaved });
  const input = useRef<HTMLInputElement>(null);
  const section = useRef<HTMLElement>(null);
  const saving = step.kind === "saving";
  const open = step.kind === "idle" || step.kind === "done";
  const unfinished = saving || step.kind === "stopped";
  useEffect(() => { onUnfinished?.(unfinished); return () => onUnfinished?.(false); }, [unfinished, onUnfinished]);
  // The long list gives way to a few lines, so the page would jump away from them. Keep them in sight.
  const kind = step.kind;
  useEffect(() => { if (kind === "saving" || kind === "stopped" || kind === "done") section.current?.scrollIntoView?.({ block: "center" }); }, [kind]);
  const over = useFileDrop(open || step.kind === "review" ? (file) => void take(file) : null);
  const held = useLeaveGuardWithWords(!open, saving
    ? "Your cellar is still being saved. Wait for the result."
    : step.kind === "stopped" ? "Not every wine is saved yet. Send the rest, or choose to stop here, then leave."
    : "Your cellar isn't saved yet. Save it, or choose to stop here, then leave.");
  // A save on its way keeps the page until its answer: the rows are already sent.
  useOnClear(cleared, () => { if (!saving) clear(); });

  const choose = () => input.current?.click();
  return (
    <section ref={section} aria-labelledby="cellar-import" className="grid gap-md">
      <input ref={input} type="file" className="sr-only" tabIndex={-1} disabled={unfinished || step.kind === "reading"} aria-label="Spreadsheet of your cellar" accept=".xlsx,.csv,.tsv,.txt"
        onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; if (file) void take(file); }} />
      {open || step.kind === "reading" ? (
        <div className={cn("grid justify-items-start gap-sm rounded-card border p-md transition-colors", over ? "border-mark bg-surface-sunken" : "border-rule")}>
          <h3 id="cellar-import" className="font-serif text-subheading">Bring in a spreadsheet</h3>
          <p className="text-control text-ink-soft">{over ? "Let go to read the file." : "Drop an .xlsx or CSV file here, or choose one. You check every line before anything is saved."}</p>
          <PressButton tone={listedWines === 0 ? "primary" : "secondary"} busy={step.kind === "reading"} onClick={choose}>{step.kind === "reading" ? "Reading…" : "Choose a file"}</PressButton>
          {step.kind === "reading" ? <p role="status" className="break-words text-control text-ink-soft">Reading {step.name}…</p> : null}
          {step.kind === "idle" && step.problem ? <p role="alert" className="break-words text-control text-risk-ink">{step.problem}</p> : null}
        </div>
      ) : null}
      {step.kind === "review" ? <CellarReview review={step.review} venueName={venueName} listedWines={listedWines} onRename={rename} onCurrency={chooseCurrency} onSave={() => void save()} onChoose={choose} onStop={clear} /> : null}
      {step.kind === "saving" || step.kind === "stopped" ? (
        <SaveProgress progress={step.progress} total={step.review.lines.length} message={step.kind === "stopped" ? step.message : null} onSend={() => void save()} onBack={reopen} onStop={() => { const some = step.progress.next > 0; clear(); if (some) onSaved(); }} />
      ) : null}
      {step.kind === "done" ? <p role="status" className="rounded-card border border-ready-ink bg-ready-wash p-md text-control text-ready-ink">{`${counted(step.wines, "wine")} and ${counted(step.bottles, "bottle")} saved for ${venueName}.`}</p> : null}
      {held}
    </section>
  );
}
