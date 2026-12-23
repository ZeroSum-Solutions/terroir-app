"use client";

import { useEffect, useId, useState } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import type { StockLevel } from "@/domains/pilot/stock-levels/contract";
import { isPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { INPUT } from "../../setup/setup-api";
import { readLevel, type LevelRead, type LevelTarget } from "./levels-api";
import { useLevel } from "./use-level";

/** How many times the signed-in session really changed while this was on screen. A return to the tab is not a change. */
export function useSessionChanges(): number {
  const [changes, setChanges] = useState(0);
  useEffect(() => {
    const changed = (event: Event) => { if (!isPilotVisibilityCheck(event)) setChanges((value) => value + 1); };
    window.addEventListener("terroir:session-changed", changed);
    return () => window.removeEventListener("terroir:session-changed", changed);
  }, []);
  return changes;
}

/**
 * "Keep at least" for one wine. It asks the server whether this person may set it and shows nothing to anyone else.
 * Nothing is saved until Save is pressed; an empty field saved clears the level.
 */
export function KeepAtLeast({ actorUserId, businessId, venueId, packageId }: { actorUserId: string; businessId: string; venueId: string; packageId: string }) {
  const session = useSessionChanges();
  // Another wine, venue, account or session starts again from nothing.
  return <LoadedLevel key={[session, actorUserId, businessId, venueId, packageId].join(":")} target={{ account: actorUserId, businessId, venueId, packageId }} />;
}

type Shown = LevelRead | { kind: "lost"; words: string | null };

function LoadedLevel({ target }: { target: LevelTarget }) {
  const [asked] = useState(target);
  const [attempt, setAttempt] = useState(0);
  const [read, setRead] = useState<Shown | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    void readLevel(asked, controller.signal).then((answer) => { if (!controller.signal.aborted) setRead(answer); });
    return () => controller.abort();
  }, [asked, attempt]);
  if (!read || read.kind === "hidden") return null;
  if (read.kind === "lost") return read.words ? <p role="alert" className="mt-sm text-control text-risk-ink">{read.words}</p> : null;
  if (read.kind === "failed") return <div className="mt-sm">
    <p role="status" className="text-control text-ink-soft">The number to keep can’t be loaded right now.</p>
    <PressButton className="mt-xs" onClick={() => { setRead(null); setAttempt((value) => value + 1); }}>Try again</PressButton>
  </div>;
  return <LevelForm target={asked} level={read.level} onLost={(words) => setRead({ kind: "lost", words })} />;
}

function LevelForm({ target, level, onLost }: { target: LevelTarget; level: StockLevel; onLost: (words: string | null) => void }) {
  const form = useLevel(target, level, onLost);
  const id = useId();
  const { notice, pending } = form;
  return <form onSubmit={(event) => { event.preventDefault(); void form.save(); }} noValidate className="mt-sm rounded-card border border-rule bg-surface p-sm">
    <label htmlFor={`${id}-level`} className="block text-control font-medium">Keep at least</label>
    <p id={`${id}-help`} className="mt-xs text-control text-ink-soft">Sealed stock in the whole venue. Today tells you when there is less. Nothing is ordered. Empty means no level.</p>
    <div className="mt-xs flex flex-wrap items-end gap-sm">
      <div className="w-32"><input id={`${id}-level`} className={INPUT} type="text" inputMode="numeric" autoComplete="off" value={form.text} disabled={form.locked}
        aria-invalid={form.invalid || undefined} aria-describedby={notice ? `${id}-help ${id}-notice` : `${id}-help`}
        onChange={(event) => form.type(event.target.value)} /></div>
      {pending ? <PressButton tone="primary" busy={form.busy} onClick={() => void form.sendAgain()}>Send it again</PressButton>
        : <PressButton type="submit" tone="primary" busy={form.busy} disabled={!form.canSave}>Save</PressButton>}
      {pending || form.mustLook ? <PressButton disabled={form.busy} onClick={() => void form.look()}>Check what is saved</PressButton> : null}
    </div>
    {notice ? <p id={`${id}-notice`} role={notice.tone === "risk" ? "alert" : "status"} className={`mt-xs break-words text-control ${notice.tone === "risk" ? "text-risk-ink" : "text-ready-ink"}`}>{notice.text}</p> : null}
  </form>;
}
