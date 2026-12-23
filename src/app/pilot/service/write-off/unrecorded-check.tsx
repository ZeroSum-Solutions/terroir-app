"use client";

import { useRef, useState } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { findInHistory } from "@/domains/custody/history-receipt";
import type { PhysicalRequest } from "@/domains/custody/physical-request";
import { clearWaitLeft } from "@/domains/custody/service-attempts";
import type { HistoryRead } from "../history-client-api";
import { useClearWait, waitWords } from "./use-clear-wait";

type Look = "none" | "looking" | "absent" | "different" | "unavailable" | "denied";
const DIFFERENT = "This bottle’s history has this entry with a different result. It was recorded, so don’t enter it again.";
const LOOK_WORDS: Record<Exclude<Look, "none" | "looking">, string> = {
  absent: "It isn’t in this bottle’s history, which was read just now.",
  different: `${DIFFERENT} Look at the history on the bottle’s card, then clear it from this device.`,
  unavailable: "This bottle’s history couldn’t load, so the entry stays. Try again.",
  denied: "You no longer have access to this bottle’s history, so the entry stays. Ask someone who has Service access.",
};

/**
 * The way out for an entry the server won't check, though an earlier try has no answer. A bottle's history shows whether
 * it was recorded, and is read again when it is cleared. An earlier try can still arrive for a while, so only looks that
 * began after that wait count. Where no history can show it, a person looks then and says so.
 */
export function UnrecordedCheck({ request, words, sentAt, disabled, read, onStartWait, onFound, onClear }: {
  request: PhysicalRequest; /** Names the entry exactly. */ words: string; /** When the last try left. */ sentAt: number | undefined; disabled: boolean;
  read: (bottleId: string) => Promise<HistoryRead>; /** No usable time is known, so the wait starts now. */ onStartWait: () => void; onFound: (receipt: unknown) => Promise<void>;
  /** `recorded`: the history holds it, with another result than was sent. `lookedAt`: when the earliest look this rests on began. */ onClear: (recorded: boolean, lookedAt: number) => Promise<void>;
}) {
  const [{ look, at }, setLook] = useState<{ look: Look; at: number }>({ look: "none", at: 0 }), [confirmedAt, setConfirmedAt] = useState<number | null>(null), [clearing, setClearing] = useState(false);
  const left = useClearWait(sentAt, onStartWait), status = useRef<HTMLParagraphElement>(null);
  const bottleId = request.action === "service" || request.action === "write_off" ? request.command.bottleId : null;
  const found = look === "absent" || look === "different", counts = found && clearWaitLeft(sentAt, at) === 0;
  const ready = !bottleId || counts, waiting = look === "looking" || clearing, over = left === 0;
  /** What the history says when read just now, and when that look began. Null when that settled the entry, or it couldn't be read. */
  async function readNow(): Promise<{ look: "absent" | "different"; at: number } | null> {
    const began = Date.now(), answer = await read(bottleId!), finding = answer.kind === "loaded" ? findInHistory(answer.history, request) : null;
    if (finding?.state === "recorded") { await onFound(finding.receipt); setLook({ look: "none", at: 0 }); return null; }
    setLook({ look: finding ? finding.state : answer.kind as "unavailable" | "denied", at: began });
    return finding ? { look: finding.state, at: began } : null;
  }
  async function lookUp() { setConfirmedAt(null); setLook({ look: "looking", at: 0 }); status.current?.focus(); await readNow(); }
  async function clear() {
    if (confirmedAt === null || waiting) return;
    setClearing(true);
    // Only what the person read and agreed to is cleared; anything else is shown to them first.
    try {
      const now = bottleId ? await readNow() : null;
      if (!bottleId) await onClear(false, confirmedAt);
      else if (now && now.look === look) await onClear(now.look === "different", Math.min(at, now.at));
      else setConfirmedAt(null);
    } finally { setClearing(false); }
  }
  const said = look === "looking" ? "Looking in this bottle’s history…" : !found && look !== "none" || counts ? LOOK_WORDS[look as keyof typeof LOOK_WORDS]
    : over ? bottleId ? `${look === "different" ? `${DIFFERENT} ` : ""}The wait is over. Look in the bottle’s history ${look === "none" ? "now" : "again"}.` : "The wait is over. Look now, then you can clear this."
    : look === "different" ? `${DIFFERENT} You can clear it from this device when you look again once the wait is over.` : look === "absent" ? "It isn’t in this bottle’s history yet. It may still arrive, so look again once the wait is over." : "";
  return <section aria-label="An entry the server won’t check" className="my-md space-y-sm rounded-card border border-risk-ink bg-surface p-md">
    <h3 className="font-serif text-subheading">See whether it was recorded</h3>
    <p className="text-control text-ink-soft">{bottleId ? "Look in the bottle’s history. If the entry is there, it’s settled. If it still isn’t there once the wait is over, you can clear it. Before you record anything on this bottle again, look at how much it holds now."
      : request.action === "comp" ? "Once the wait is over, open “Losses and comps” below for the day of the pour. If the pour is listed as on the house, it’s already marked. Clearing this only stops asking: the pour stays recorded, and it won’t be marked from here."
      : "Once the wait is over, refresh stock above and see whether this wine’s bottles are set up. If they aren’t, you can clear this. Then go by what stock shows for this delivery."}</p>
    {over ? null : <p role="timer" className="text-control font-medium">{left === null ? "An earlier try may still arrive. Starting the wait…" : `An earlier try may still arrive. You can clear this in ${waitWords(left)}. Sending it again starts the wait over.`}</p>}
    {bottleId ? <PressButton busy={look === "looking"} disabled={disabled || waiting} onClick={() => void lookUp()}>Look in this bottle’s history</PressButton> : null}
    <p ref={status} tabIndex={-1} role="status" className="rounded-sm text-control focus-ring">{said}</p>
    {ready ? <>
      <label className="flex min-h-11 items-center gap-sm break-words text-control"><input type="checkbox" disabled={disabled || waiting || !over} checked={confirmedAt !== null} onChange={event => setConfirmedAt(event.target.checked ? Date.now() : null)} />
        <span className="min-w-0">{look === "different" ? "I’ve seen that it was recorded. Clear this from the device:" : "I’ve checked. Clear this from the device:"} {words}.</span></label>
      <PressButton busy={clearing} disabled={disabled || waiting || !over || confirmedAt === null} onClick={() => void clear()}>Clear this entry</PressButton>
    </> : null}
  </section>;
}
