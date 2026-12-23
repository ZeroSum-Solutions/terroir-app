"use client";

import { useEffect, useId, useState, type FormEvent } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { MAX_STOCK_LEVEL, parseLevel, sealedWords, type StockLevel } from "@/domains/pilot/stock-levels/contract";
import { INPUT, useAnswerGuard, useLeaveGuard } from "../../setup/setup-api";
import { readLevel, saveLevel, type LevelRead, type LevelTarget } from "./levels-api";

const levelWords = (level: Pick<StockLevel, "minPackages" | "packageKind">) =>
  (level.minPackages === null ? "no level" : `at least ${sealedWords(level.minPackages, level.packageKind)}`);

/**
 * "Keep at least" for one wine. It asks the server whether this person may set it and shows nothing to anyone else.
 * Nothing is saved until Save is pressed; an empty field saved clears the level.
 */
export function KeepAtLeast({ actorUserId, businessId, venueId, packageId }: { actorUserId: string; businessId: string; venueId: string; packageId: string }) {
  // Another wine, venue or account starts again from nothing.
  return <LoadedLevel key={[actorUserId, businessId, venueId, packageId].join(":")} target={{ account: actorUserId, businessId, venueId, packageId }} />;
}

function LoadedLevel({ target }: { target: LevelTarget }) {
  const [asked] = useState(target);
  const [attempt, setAttempt] = useState(0);
  const [read, setRead] = useState<LevelRead | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    void readLevel(asked, controller.signal).then((answer) => { if (!controller.signal.aborted) setRead(answer); });
    return () => controller.abort();
  }, [asked, attempt]);
  if (!read || read.kind === "hidden") return null;
  if (read.kind === "failed") return <div className="mt-sm">
    <p role="status" className="text-control text-ink-soft">The number to keep can’t be loaded right now.</p>
    <PressButton className="mt-xs" onClick={() => { setRead(null); setAttempt((value) => value + 1); }}>Try again</PressButton>
  </div>;
  return <LevelForm target={asked} level={read.level} onLost={() => setRead({ kind: "hidden" })} />;
}

type Notice = { tone: "ok" | "risk"; text: string };

function LevelForm({ target, level, onLost }: { target: LevelTarget; level: StockLevel; onLost: () => void }) {
  const [stored, setStored] = useState(level);
  const [text, setText] = useState(level.minPackages?.toString() ?? "");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [invalid, setInvalid] = useState(false);
  const answerGuard = useAnswerGuard();
  const id = useId();
  const typed = parseLevel(text), changed = typed !== stored.minPackages;
  useLeaveGuard(busy || changed);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy || !changed) return;
    if (typed === undefined) {
      setInvalid(true);
      setNotice({ tone: "risk", text: `Enter a whole number from 1 to ${MAX_STOCK_LEVEL.toLocaleString("en-US")}, or leave it empty for no level.` });
      return;
    }
    setBusy(true);
    setNotice(null);
    const answer = await saveLevel(target, stored.levelVersion, typed, answerGuard());
    if (!answer) return;
    setBusy(false);
    if (answer.ok) {
      const saved = { ...stored, minPackages: answer.data.minPackages, levelVersion: answer.data.levelVersion };
      setStored(saved);
      setText(saved.minPackages?.toString() ?? "");
      setNotice({ tone: "ok", text: `Saved: ${levelWords(saved)}.` });
      return;
    }
    const { current } = answer;
    if (current?.kind === "hidden") { onLost(); return; }
    // The typed number stays. The next press is made from what is stored now, which the message names.
    if (current?.kind === "ready") setStored(current.level);
    setNotice({ tone: "risk", text: current?.kind === "ready" ? `${answer.message} It is now ${levelWords(current.level)}.` : answer.message });
  }

  return <form onSubmit={(event) => void save(event)} noValidate className="mt-sm rounded-card border border-rule bg-surface p-sm">
    <label htmlFor={`${id}-level`} className="block text-control font-medium">Keep at least</label>
    <p id={`${id}-help`} className="mt-xs text-control text-ink-soft">Sealed stock in the whole venue. Today tells you when there is less. Nothing is ordered. Empty means no level.</p>
    <div className="mt-xs flex flex-wrap items-end gap-sm">
      <div className="w-32"><input id={`${id}-level`} className={INPUT} type="text" inputMode="numeric" autoComplete="off" maxLength={4} value={text} disabled={busy}
        aria-invalid={invalid || undefined} aria-describedby={notice ? `${id}-help ${id}-notice` : `${id}-help`}
        onChange={(event) => { setText(event.target.value); setInvalid(false); setNotice(null); }} /></div>
      <PressButton type="submit" tone="primary" busy={busy} disabled={!changed}>Save</PressButton>
    </div>
    {notice ? <p id={`${id}-notice`} role={notice.tone === "risk" ? "alert" : "status"} className={`mt-xs text-control ${notice.tone === "risk" ? "text-risk-ink" : "text-ready-ink"}`}>{notice.text}</p> : null}
  </form>;
}
