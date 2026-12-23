"use client";
import { useState } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { noteForOwner, type MissingWineFacts } from "./details";

/** Names the missing wine and gives the words to ask an owner. Terroir sends nothing. */
export function AskOwner({ facts, venueName, locked, onLookAgain }: { facts: MissingWineFacts; venueName: string; locked: boolean; onLookAgain?: () => void }) {
  const [copied, setCopied] = useState<"yes" | "no" | null>(null);
  const note = noteForOwner(facts, venueName), row = facts.row?.sourceRow;
  async function copy() {
    try { await navigator.clipboard.writeText(note); setCopied("yes"); } catch { setCopied("no"); }
  }
  return <div className="space-y-sm" data-missing-wine="receiver">
    <p className="break-words text-control">{facts.substituted ? "If the wine that came isn’t on the wine list, an owner must add it first."
      : facts.offered ? <>If no wine above is <span className="font-medium">{facts.words}</span>, an owner must add it first.</>
      : <><span className="font-medium">{facts.words}</span> isn’t on the wine list at {venueName}. An owner must add it before it can go into stock.</>}{row ? " This row stays here, and you can save the others." : ""}</p>
    <div className="flex flex-wrap gap-sm">
      <PressButton aria-label={row ? `Copy details for an owner, row ${row}` : undefined} onClick={() => void copy()}>Copy details for an owner</PressButton>
      {onLookAgain ? <PressButton aria-label={row ? `Look again for row ${row}` : undefined} disabled={locked} onClick={onLookAgain}>Look again</PressButton> : null}
    </div>
    <p role="status" className="text-body-sm text-ink-soft">{copied === "yes" ? "Copied. Nothing was sent: paste it into a message to an owner." : copied === "no" ? "This browser couldn’t copy it. Select the words below and copy them." : ""}</p>
    {copied === "no" ? <p className="select-all whitespace-pre-line break-words rounded-card border border-rule p-sm text-body-sm">{note}</p> : null}
  </div>;
}
