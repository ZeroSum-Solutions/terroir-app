"use client";

import { useRef, useState } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { findInHistory } from "@/domains/custody/history-receipt";
import type { PhysicalRequest } from "@/domains/custody/physical-request";
import type { HistoryRead } from "../history-client-api";

type Look = "none" | "looking" | "absent" | "different" | "unavailable" | "denied";
const LOOK_WORDS: Record<Exclude<Look, "none" | "looking">, string> = {
  absent: "It isn’t in this bottle’s history, which was read just now.",
  different: "This bottle’s history has this entry with a different result. It was recorded, so don’t enter it again. Look at the history on the bottle’s card, then clear it from this device.",
  unavailable: "This bottle’s history couldn’t load, so the entry stays. Try again.",
  denied: "You no longer have access to this bottle’s history, so the entry stays. Ask someone who has Service access.",
};

/**
 * The way out for an entry the server won't check, though an earlier try has no answer. A bottle's history shows whether
 * it was recorded, and is read again when it is cleared. Where no history can show it, a person looks and says so.
 */
export function UnrecordedCheck({ request, words, disabled, read, onFound, onClear }: {
  request: PhysicalRequest; /** Names the entry exactly. */ words: string; disabled: boolean;
  read: (bottleId: string) => Promise<HistoryRead>; onFound: (receipt: unknown) => Promise<void>; /** `recorded`: the history holds it, with another result than was sent. */ onClear: (recorded: boolean) => Promise<void>;
}) {
  const [look, setLook] = useState<Look>("none"), [confirmed, setConfirmed] = useState(false), [clearing, setClearing] = useState(false);
  const status = useRef<HTMLParagraphElement>(null);
  const bottleId = request.action === "service" || request.action === "write_off" ? request.command.bottleId : null;
  const ready = !bottleId || look === "absent" || look === "different", waiting = look === "looking" || clearing;
  /** What the history says when read just now. Null when that settled the entry, or it couldn't be read. */
  async function readNow(): Promise<"absent" | "different" | null> {
    if (!bottleId) return "absent";
    const answer = await read(bottleId), finding = answer.kind === "loaded" ? findInHistory(answer.history, request) : null;
    if (finding?.state === "recorded") { await onFound(finding.receipt); setLook("none"); return null; }
    setLook(finding ? finding.state : answer.kind as "unavailable" | "denied");
    return finding?.state ?? null;
  }
  async function lookUp() { setConfirmed(false); setLook("looking"); status.current?.focus(); await readNow(); }
  async function clear() {
    if (!confirmed || waiting) return;
    setClearing(true);
    // Only what the person read and agreed to is cleared; anything else is shown to them first.
    try { const now = await readNow(); if (now && now === (bottleId ? look : "absent")) await onClear(now === "different"); else setConfirmed(false); } finally { setClearing(false); }
  }
  return <section aria-label="An entry the server won’t check" className="my-md space-y-sm rounded-card border border-risk-ink bg-surface p-md">
    <h3 className="font-serif text-subheading">See whether it was recorded</h3>
    <p className="text-control text-ink-soft">{bottleId ? "Look in the bottle’s history first. If the entry is there, it’s settled. If it isn’t, you can clear it and enter it again."
      : request.action === "comp" ? "Open “Losses and comps” below for the day of the pour. If the pour is listed as on the house, it’s already marked. Clearing this only stops asking: the pour stays recorded, and it won’t be marked from here."
      : "Refresh stock above and see whether this wine’s bottles are already set up. If they aren’t, clear this and set them up again."}</p>
    {bottleId ? <PressButton busy={look === "looking"} disabled={disabled || waiting} onClick={() => void lookUp()}>Look in this bottle’s history</PressButton> : null}
    <p ref={status} tabIndex={-1} role="status" className="rounded-sm text-control focus-ring">{look === "looking" ? "Looking in this bottle’s history…" : look === "none" ? "" : LOOK_WORDS[look]}</p>
    {ready ? <>
      <label className="flex min-h-11 items-center gap-sm break-words text-control"><input type="checkbox" disabled={disabled || waiting} checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />
        <span className="min-w-0">{look === "different" ? "I’ve seen that it was recorded. Clear this from the device:" : "I’ve checked. Clear this from the device:"} {words}.</span></label>
      <PressButton busy={clearing} disabled={disabled || waiting || !confirmed} onClick={() => void clear()}>Clear this entry</PressButton>
    </> : null}
  </section>;
}
