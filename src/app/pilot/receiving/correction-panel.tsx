"use client";
import { startTransition, useEffect, useRef, useState, type ReactNode } from "react";
import { ActionIsland } from "@/components/terroir-ui/action-island";
import { SelectField } from "@/components/terroir-ui/select-field";
import { PressButton } from "@/components/terroir-ui/press-button";
import { correctionSubmissionSchema, type ReceiptHistoryRow } from "@/domains/pilot/receiving/history";
import { readCorrectionState, saveCorrectionState, beginCorrectionOperation,advanceCorrectionOutcome,clearCorrectionOperation,type CorrectionState } from "@/domains/pilot/receiving/correction-recovery";
import { receivingScopeSchema, type ReceivingScope } from "@/domains/pilot/receiving/review-draft";
import { submitCorrection } from "./history-api";
import { LISTED_TWICE, saysListedTwice, type LookupCandidateView, type LookupOutcome } from "./receiving-api";
import { ReplacementFields } from "./history/replacement-fields";
import { useOriginalCosts, type OriginalCosts } from "./history/use-original-costs";
import type { UnsavedCorrection } from "./history/unsaved-correction";
import { severalWines } from "./history/receipt-list";
import { INPUT } from "./receiving-styles";
import { formatVenueTime } from "../today/venue-time";
import { shortRef } from "../service/service-words";
const bottles = (count: number, ml: number) => `${count} ${count === 1 ? "package" : "packages"} of ${ml} ml`;
const JOURNAL_HEADING = { uncertain: "Correction not confirmed yet", rejected: "Correction refused", confirmed: "Correction recorded" } as const;
const NOT_SAVED = "This device couldn’t save the correction, so nothing was sent. What you entered is still here.";
const ELSEWHERE = "This correction changed in another window, so your last change here wasn’t kept. Check what’s shown now.";
/** Only a confirmed correction may sound done. */
const DEED = { reverse: { done: "taken back out of stock", asked: "asked to take it back out of stock" }, replace: { done: "taken back and replaced", asked: "asked to take it back and replace it" } } as const;
export function CorrectionPanel({ scope, canCorrect, canReplace, candidate, search, costs = null, unsaved, receiptLines, refresh, children }: { scope: ReceivingScope; canCorrect: boolean; canReplace: boolean;
  candidate: LookupCandidateView | null; search?: (text: string) => Promise<LookupOutcome>;
  /** Null for a person who may not see costs. */
  costs?: OriginalCosts | null;
  /** Holds what this device could not save while the panel is off the screen. */
  unsaved?: UnsavedCorrection;
  /** Every wine on one receipt, as shown or, with `fresh`, as it is saved now. Throws when it can’t be read. */
  receiptLines?: (receiptId: string, fresh?: boolean) => Promise<readonly ReceiptHistoryRow[]>;
  /** Reads the receipts again; the id is the receipt whose correction was just answered. */
  refresh: (receiptId?: string) => void;
  /** The receipts themselves. Each one is given its own “Correct this receipt” button, or nothing when it can’t be corrected. */
  children?: (correct: (row: ReceiptHistoryRow) => ReactNode) => ReactNode }) {
  const [state, setState] = useState<CorrectionState>({ version: 1, scope, draft: null, journal: null });
  const [blocked, setBlocked] = useState(true); const [busy, setBusy] = useState(false); const [asking, setAsking] = useState(false); const [notice, setNotice] = useState(""); const busyRef = useRef(false); const generation = useRef(0);
  /** What this window last read from the device or saved there, so a change made in another window is noticed. */
  const stored = useRef<CorrectionState | null>(null);
  function take(next: CorrectionState) { unsaved?.clear(); stored.current = next; setState(next); }
  const [chosen, setChosen] = useState<string | null>(null); const status = useRef<HTMLParagraphElement>(null);
  const scopeKey = JSON.stringify(receivingScopeSchema.parse(scope));
  useEffect(() => { generation.current += 1; const held = unsaved?.read(scope) ?? null;
    try { const restored = readCorrectionState(scope), typed = held && JSON.stringify(restored) === JSON.stringify(held.stored) ? held.next : null; stored.current = restored; if (!typed) unsaved?.clear();
      startTransition(() => { setState(typed ?? restored); setBlocked(typed !== null); setChosen(typed?.draft?.row.receiptId ?? null); setNotice(typed ? NOT_SAVED : held ? ELSEWHERE : ""); }); }
    catch { startTransition(() => { if (held) { stored.current = held.stored; setState(held.next); } setBlocked(true); setNotice("This device can’t read its saved correction, so no correction can be started."); }); }
    return () => { generation.current += 1; };
  // Scope is fully represented by the canonical primitive key.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopeKey]);
  useEffect(() => { const guard = (event: Event) => { if (blocked) event.preventDefault(); };
    window.addEventListener("terroir:workspace-navigation", guard); return () => window.removeEventListener("terroir:workspace-navigation", guard);
  }, [blocked]);
  function restoreStored(){try{take(readCorrectionState(scope));return true;}catch{setBlocked(true);return false;}}
  function retain(next: CorrectionState): boolean {
    if (saveCorrectionState(next, undefined, stored.current?.draft ?? null)) { setBlocked(!restoreStored()); return true; }
    let current: CorrectionState | null = null; try { current = readCorrectionState(scope); } catch { /* Nothing on this device can be read, so there is nothing to compare. */ }
    if (current && JSON.stringify(current) !== JSON.stringify(stored.current)) {
      take(current); setBlocked(false); setNotice(ELSEWHERE); return false;
    }
    // Kept on screen exactly as entered: “Try saving” sends this same entry to the device again.
    unsaved?.keep({ next, stored: stored.current }); setState(next); setBlocked(true); setNotice(NOT_SAVED); return false; }
  function clear(draft?:CorrectionState["draft"]){if(!state.journal)return false;const cleared=clearCorrectionOperation(scope,state.journal,draft,undefined,stored.current?.draft??null);if(!cleared){restoreStored();setNotice("This correction changed in another window. Check it below before clearing it.");return false;}take(cleared);return true;}
  function select(row:ReceiptHistoryRow){const draft={row,mode:"reverse" as const,reason:"",sourceRef:row.sourceRef,packageCount:String(row.packageCount),candidate:null};if(state.journal?clear(draft):retain({...state,draft})){setNotice("");setChosen(row.receiptId);}}
  const pending = state.journal && state.journal.status !== "confirmed";
  const locked = busy || blocked || Boolean(pending);
  function edit(patch: Partial<NonNullable<CorrectionState["draft"]>>) { if (state.draft && !locked) retain({ ...state, draft: { ...state.draft, ...patch } }); }
  const original = useOriginalCosts(state.draft?.mode === "replace" ? state.draft.row.receiptId : null, costs), checking = original === "reading";
  async function send(retry = false) {
    if (busyRef.current || blocked) return;
    let journal = state.journal; const epoch = generation.current;
    if (!retry) {
      if (!state.draft || pending || checking || asking || !canCorrect || (state.draft.mode === "replace" && !canReplace)) return;
      try { const draft = state.draft; const count = draft.packageCount;
        if (draft.mode === "replace" && (!draft.candidate || !/^[0-9]{1,10}$/.test(count))) throw new Error("invalid_replacement");
        const submission = correctionSubmissionSchema.parse({ mode: draft.mode, operationKey: crypto.randomUUID(), expectedActorUserId: scope.actorUserId,
          receiptId: draft.row.receiptId, reason: draft.reason.trim(), sourceRef: draft.sourceRef.trim(), ...(draft.mode === "replace" ? { replacement: {
            approvalId: draft.candidate!.approvalId, packageId: draft.candidate!.packageId, packageCount: Number(count), packageVolumeMl: draft.candidate!.volumeMl } } : {}) });
        journal = { submission, canonicalSubmission: JSON.stringify(submission), label: draft.row, replacementLabel: draft.mode === "replace" ? draft.candidate : null, status: "uncertain" };
      } catch { setNotice("Give a reason and a reference. For a replacement, also choose the wine and a whole number of packages."); return; }
      const wines = await wineCount(state.draft.row.receiptId); if (epoch !== generation.current) return;
      if (wines !== 1) { setNotice(wines === null ? "We couldn’t check what else is on this receipt, so nothing was sent. Try again." : wines ? `Nothing was sent. ${severalWines(wines)}` : "That receipt isn’t in this venue’s history, so nothing was sent."); return; }
      if (state.draft.mode === "replace") {
        const twice = await listedTwice(state.draft.candidate!); if (epoch !== generation.current) return;
        if (twice) { setNotice(`Nothing was sent. ${LISTED_TWICE}`); return; }
      }
    }
    if (!journal || journal.status === "confirmed") return;
    const frozen=beginCorrectionOperation({...state,journal:{...journal,status:"uncertain"}},state.journal,undefined,stored.current?.draft??null);
    if(!frozen?.journal){restoreStored();setNotice("This correction changed in another window. Check it below before sending.");return;}
    take(frozen);journal=frozen.journal;if(journal.status!=="uncertain")return;
    busyRef.current = true; setBusy(true); setNotice("Sending the correction…"); status.current?.focus();
    const outcome = await submitCorrection(scope, journal.submission);
    const access="access" in outcome&&outcome.access;
    // The first send never reached the ledger. After an unanswered one, only the receipt itself can tell.
    const reversed=outcome.kind==="invalid"&&retry?await isReversed(journal.submission.receiptId):false;
    const next=advanceCorrectionOutcome(scope,journal.submission,{status:outcome.kind==="confirmed"?"confirmed":outcome.kind==="rejected"||outcome.kind==="invalid"&&reversed!==null?"rejected":"uncertain",...(outcome.kind==="confirmed"?{result:outcome.result}:{})});busyRef.current=false;
    if (epoch !== generation.current) return; setBusy(false);
    if (next?.journal?.status === "rejected" && outcome.kind === "invalid" && reversed) {
      const cleared = clearCorrectionOperation(scope, next.journal, null, undefined, next.draft); take(cleared ?? next);
      setNotice("This receipt has already been taken back, by this correction or another one. Nothing more was sent. Check in the list what replaced it."); refresh(journal.submission.receiptId); return;
    }
    if(next)take(next);else restoreStored();setBlocked(!next);
    setNotice(!next ? "This device couldn’t save the answer. Keep this page open and check again." : next.journal?.status === "confirmed" ? "The correction is recorded. The original receipt stays in the history."
      : next.journal?.status === "rejected" && outcome.kind === "invalid" ? "This correction can’t be used as it is, and stock didn’t change. Clear it, then check the wine and the number."
      : next.journal?.status === "rejected" ? "The correction was refused and stock didn’t change. Some of it may already be opened or used. Check the receipt before trying again."
        : access ? "You no longer have the right to correct receipts here, so we couldn’t check this one. It’s kept on this device."
          : "We didn’t get an answer. It may already be recorded, so don’t enter it again: use “Check and send again”.");
    if (next?.journal?.status === "confirmed" || next?.journal?.status === "rejected" || access) refresh(journal.submission.receiptId);
  }
  async function wineCount(receiptId: string): Promise<number | null> {
    if (!receiptLines) return 1;
    busyRef.current = true; setBusy(true); setNotice("Checking the receipt…");
    try { return (await receiptLines(receiptId)).length; } catch { return null; } finally { busyRef.current = false; setBusy(false); }
  }
  /** A copy of the wine may have been added since it was chosen. An answer that doesn't come is no proof, and the save itself then says so. */
  async function listedTwice(wine: LookupCandidateView): Promise<boolean> {
    if (!search) return false;
    busyRef.current = true; setBusy(true); setNotice("Checking the wine…");
    try { return saysListedTwice(await search(wine.canonicalIdentity), wine); } catch { return false; } finally { busyRef.current = false; setBusy(false); }
  }
  /** Whether the original is already taken back, or null when that can’t be read. */
  async function isReversed(receiptId: string): Promise<boolean | null> {
    try { const lines = await receiptLines?.(receiptId, true); return lines?.length ? lines.some((line) => line.reversed) : null; } catch { return null; }
  }
  const journal = state.journal, draft = state.draft;
  // A sent correction speaks for itself: its form comes back only after a refusal.
  const form = draft && !(journal && journal.status !== "rejected" && journal.submission.receiptId === draft.row.receiptId) ? draft : null;
  const correct = (row: ReceiptHistoryRow) => canCorrect && !row.reversed && !(journal?.status === "confirmed" && journal.submission.receiptId === row.receiptId) ? <PressButton className="mt-sm" disabled={locked} onClick={() => select(row)}
    aria-label={`Correct this receipt: ${row.producerName} ${row.wineName}, ${bottles(row.packageCount, row.packageVolumeMl)}, ref ${shortRef(row.receiptId)}`}>Correct this receipt</PressButton> : null;
  return <><section aria-label="Receipt corrections" className="space-y-sm">
    {journal ? <div className={`rounded-card border bg-surface p-md shadow-card ${pending ? "border-risk-ink" : "border-rule"}`}><h3 className="font-serif text-subheading">{JOURNAL_HEADING[journal.status]}</h3>
      <p className="mt-xs break-words text-control">{journal.label.producerName} {journal.label.wineName} · {bottles(journal.label.packageCount, journal.label.packageVolumeMl)} · {DEED[journal.submission.mode][journal.status === "confirmed" ? "done" : "asked"]}</p>
      {journal.submission.mode === "replace" ? <p className="mt-xs break-words text-control">{journal.status === "confirmed" ? "Replaced with" : "To be replaced with"} {journal.replacementLabel?.producerName} {journal.replacementLabel?.wineName} · {bottles(journal.submission.replacement.packageCount, journal.submission.replacement.packageVolumeMl)}</p> : null}
      <p className="mt-xs break-words text-control text-grey">{journal.submission.reason} · {journal.submission.sourceRef} · ref {shortRef(journal.submission.operationKey)}</p>
      {pending && journal.status !== "rejected" ? <PressButton className="mt-sm" busy={busy} disabled={busy || blocked} onClick={() => void send(true)}>Check and send again</PressButton> : null}
      {journal.status === "rejected" ? <PressButton className="mt-sm" disabled={busy || blocked} onClick={() => { const receiptId = journal.submission.receiptId; if (clear()) refresh(receiptId); }}>Clear and reload receipts</PressButton> : null}</div> : null}
    {form ? <ActionIsland key={`${form.row.receiptId}:${chosen === form.row.receiptId}`} defaultOpen={chosen === form.row.receiptId} label="Correct a receipt" title="Correct a receipt" dirty={Boolean(pending)} blockedMessage="Clear the refused correction before closing this.">
      <p className="break-words text-control">{form.row.producerName} {form.row.wineName} · {bottles(form.row.packageCount, form.row.packageVolumeMl)} · {formatVenueTime(form.row.receivedAt) ?? "time not recorded"} · ref {shortRef(form.row.receiptId)}</p>
      <p className="mt-xs text-control text-grey">The original receipt stays in the history. Bottles already opened or used can’t be corrected here.</p>
      <label className="mt-md block text-control">What needs to happen<SelectField className={INPUT} value={form.mode} disabled={locked} onChange={(event) => edit({ mode: event.target.value as "reverse" | "replace" })}><option value="reverse">Take it back out of stock</option>{canReplace ? <option value="replace">Take it back out and add the right wine instead</option> : null}</SelectField></label>
      {form.mode === "replace" ? <ReplacementFields key={form.row.receiptId} draft={form} locked={locked || !canReplace} asking={asking} onAsking={setAsking} candidate={candidate} search={search} original={original} edit={edit} /> : null}
      <label className="mt-sm block text-control">Why it’s being corrected<input className={INPUT} maxLength={1000} disabled={locked} value={form.reason} onChange={(event) => edit({ reason: event.target.value })} /></label><label className="mt-sm block text-control">Invoice or reference<input className={INPUT} maxLength={400} disabled={locked} value={form.sourceRef} onChange={(event) => edit({ sourceRef: event.target.value })} /></label><PressButton className="mt-md" tone="primary" busy={busy} disabled={locked || checking || asking || !canCorrect || (form.mode === "replace" && !canReplace)} onClick={() => void send()}>Save correction</PressButton>
    </ActionIsland> : null}<p ref={status} tabIndex={-1} role="status" className={`text-control ${journal?.status === "confirmed" || busy ? "text-ink-soft" : "text-risk-ink"}`}>{notice}</p>{blocked ? <PressButton onClick={() => { if (retain(state)) setNotice("Saved on this device."); }}>Try saving on this device again</PressButton> : null}
  </section>{children?.(correct)}</>;
}
