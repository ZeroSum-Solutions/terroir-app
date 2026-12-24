"use client";
import { startTransition, useEffect, useRef, useState, type ReactNode } from "react";
import { ActionIsland } from "@/components/terroir-ui/action-island";
import { SelectField } from "@/components/terroir-ui/select-field";
import { PressButton } from "@/components/terroir-ui/press-button";
import { correctionSubmissionSchema, type ReceiptHistoryRow } from "@/domains/pilot/receiving/history";
import { readCorrectionState, saveCorrectionState, beginCorrectionOperation,advanceCorrectionOutcome,clearCorrectionOperation,type CorrectionState } from "@/domains/pilot/receiving/correction-recovery";
import { countNotice } from "@/domains/pilot/receiving/receipt-corrections";
import { receivingScopeSchema, type ReceivingScope } from "@/domains/pilot/receiving/review-draft";
import { submitCorrection } from "./history-api";
import type { LookupCandidateView, LookupOutcome } from "./receiving-api";
import { ReplacementFields } from "./history/replacement-fields";
import { useOriginalCosts, type OriginalCosts } from "./history/use-original-costs";
import { INPUT } from "./receiving-styles";
import { formatVenueTime } from "../today/venue-time";
import { shortRef } from "../service/service-words";
const bottles = (count: number, ml: number) => `${count} ${count === 1 ? "package" : "packages"} of ${ml} ml`;
const JOURNAL_HEADING = { uncertain: "Correction not confirmed yet", rejected: "Correction refused", confirmed: "Correction recorded" } as const;
export function CorrectionPanel({ scope, canCorrect, canReplace, candidate, search, costs = null, refresh, children }: { scope: ReceivingScope; canCorrect: boolean; canReplace: boolean;
  candidate: LookupCandidateView | null; search?: (text: string) => Promise<LookupOutcome>;
  /** Null for a person who may not see costs. */
  costs?: OriginalCosts | null;
  /** Reads the receipts again; the id is the receipt whose correction was just answered. */
  refresh: (receiptId?: string) => void;
  /** The receipts themselves. Each one is given its own “Correct this receipt” button, or nothing when it can’t be corrected. */
  children?: (correct: (row: ReceiptHistoryRow) => ReactNode) => ReactNode }) {
  const [state, setState] = useState<CorrectionState>({ version: 1, scope, draft: null, journal: null });
  const [blocked, setBlocked] = useState(true); const [busy, setBusy] = useState(false); const [notice, setNotice] = useState(""); const busyRef = useRef(false); const generation = useRef(0);
  const [chosen, setChosen] = useState<string | null>(null); const status = useRef<HTMLParagraphElement>(null);
  const scopeKey = JSON.stringify(receivingScopeSchema.parse(scope));
  useEffect(() => { generation.current += 1; try { const restored = readCorrectionState(scope); startTransition(() => { setState(restored); setBlocked(false); }); }
    catch { startTransition(() => { setBlocked(true); setNotice("This device can’t read its saved correction, so no correction can be started."); }); }
    return () => { generation.current += 1; };
  // Scope is fully represented by the canonical primitive key.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopeKey]);
  useEffect(() => { const guard = (event: Event) => { if (blocked) event.preventDefault(); };
    window.addEventListener("terroir:workspace-navigation", guard); return () => window.removeEventListener("terroir:workspace-navigation", guard);
  }, [blocked]);
  function restoreStored(){try{setState(readCorrectionState(scope));return true;}catch{setBlocked(true);return false;}}
  function retain(next: CorrectionState): boolean { const saved = saveCorrectionState(next);const restored=restoreStored();setBlocked(!saved||!restored);
    if (!saved) setNotice("This device couldn’t save the correction, so nothing was sent."); return saved; }
  function clear(draft?:CorrectionState["draft"]){if(!state.journal)return false;const cleared=clearCorrectionOperation(scope,state.journal,draft);if(!cleared){restoreStored();setNotice("This correction changed in another window. Check it below before clearing it.");return false;}setState(cleared);return true;}
  function select(row:ReceiptHistoryRow){const draft={row,mode:"reverse" as const,reason:"",sourceRef:row.sourceRef,packageCount:String(row.packageCount),candidate:null};if(state.journal?clear(draft):retain({...state,draft})){setNotice("");setChosen(row.receiptId);}}
  const pending = state.journal && state.journal.status !== "confirmed";
  const locked = busy || blocked || Boolean(pending);
  function edit(patch: Partial<NonNullable<CorrectionState["draft"]>>) { if (state.draft && !locked) retain({ ...state, draft: { ...state.draft, ...patch } }); }
  const original = useOriginalCosts(state.draft?.mode === "replace" ? state.draft.row.receiptId : null, costs), checking = original === "reading";
  async function send(retry = false) {
    if (busyRef.current || blocked) return;
    let journal = state.journal;
    if (!retry) {
      if (!state.draft || pending || checking || !canCorrect || (state.draft.mode === "replace" && !canReplace)) return;
      try { const draft = state.draft; const count = draft.packageCount;
        if (draft.mode === "replace" && (!draft.candidate || !/^[0-9]{1,10}$/.test(count))) throw new Error("invalid_replacement");
        const submission = correctionSubmissionSchema.parse({ mode: draft.mode, operationKey: crypto.randomUUID(), expectedActorUserId: scope.actorUserId,
          receiptId: draft.row.receiptId, reason: draft.reason.trim(), sourceRef: draft.sourceRef.trim(), ...(draft.mode === "replace" ? { replacement: {
            approvalId: draft.candidate!.approvalId, packageId: draft.candidate!.packageId, packageCount: Number(count), packageVolumeMl: draft.candidate!.volumeMl } } : {}) });
        journal = { submission, canonicalSubmission: JSON.stringify(submission), label: draft.row, replacementLabel: draft.mode === "replace" ? draft.candidate : null, status: "uncertain" };
      } catch { setNotice("Give a reason and a reference. For a replacement, also choose the wine and a whole number of packages."); return; }
    }
    if (!journal || journal.status === "confirmed") return;
    const frozen=beginCorrectionOperation({...state,journal:{...journal,status:"uncertain"}},state.journal);
    if(!frozen?.journal){restoreStored();setNotice("This correction changed in another window. Check it below before sending.");return;}
    setState(frozen);journal=frozen.journal;if(journal.status!=="uncertain")return;
    busyRef.current = true; setBusy(true); setNotice("Sending the correction…"); status.current?.focus(); const epoch = generation.current;
    const outcome = await submitCorrection(scope, journal.submission);
    const access=outcome.kind!=="confirmed"&&outcome.access;
    const next=advanceCorrectionOutcome(scope,journal.submission,{status:outcome.kind==="confirmed"?"confirmed":outcome.kind==="rejected"?"rejected":"uncertain",...(outcome.kind==="confirmed"?{result:outcome.result}:{})});busyRef.current=false;
    if (epoch !== generation.current) return; setBusy(false); if(next)setState(next);else restoreStored();setBlocked(!next);
    setNotice(!next ? "This device couldn’t save the answer. Keep this page open and check again." : next.journal?.status === "confirmed" ? "The correction is recorded. The original receipt stays in the history."
      : next.journal?.status === "rejected" ? "The correction was refused and stock didn’t change. Some of it may already be opened, used or moved to another place. If bottles were moved or changed after a count, count them again where they stand, then try again."
        : access ? "You no longer have the right to correct receipts here, so we couldn’t check this one. It’s kept on this device."
          : "We didn’t get an answer. It may already be recorded, so don’t enter it again: use “Check and send again”.");
    if (next?.journal?.status === "confirmed" || next?.journal?.status === "rejected" || access) refresh(journal.submission.receiptId);
  }
  const journal = state.journal, draft = state.draft;
  // A sent correction speaks for itself: its form comes back only after a refusal.
  const form = draft && !(journal && journal.status !== "rejected" && journal.submission.receiptId === draft.row.receiptId) ? draft : null;
  const correct = (row: ReceiptHistoryRow) => canCorrect && !row.reversed && !(journal?.status === "confirmed" && journal.submission.receiptId === row.receiptId) ? <PressButton className="mt-sm" disabled={locked} onClick={() => select(row)}
    aria-label={`Correct this receipt: ${row.producerName} ${row.wineName}, ${bottles(row.packageCount, row.packageVolumeMl)}, ref ${shortRef(row.receiptId)}`}>Correct this receipt</PressButton> : null;
  return <><section aria-label="Receipt corrections" className="space-y-sm">
    {journal ? <div className={`rounded-card border bg-surface p-md shadow-card ${pending ? "border-risk-ink" : "border-rule"}`}><h3 className="font-serif text-subheading">{JOURNAL_HEADING[journal.status]}</h3>
      <p className="mt-xs break-words text-control">{journal.label.producerName} {journal.label.wineName} · {bottles(journal.label.packageCount, journal.label.packageVolumeMl)} · {journal.status === "confirmed" ? (journal.submission.mode === "reverse" ? "taken back out of stock" : "taken back and replaced") : (journal.submission.mode === "reverse" ? "take it back out of stock" : "take it back and replace it")}</p>
      {journal.submission.mode === "replace" ? <p className="mt-xs break-words text-control">{journal.status === "confirmed" ? "Replaced with" : "Replace with"} {journal.replacementLabel?.producerName} {journal.replacementLabel?.wineName} · {bottles(journal.submission.replacement.packageCount, journal.submission.replacement.packageVolumeMl)}</p> : null}
      <p className="mt-xs break-words text-control text-grey">{journal.submission.reason} · {journal.submission.sourceRef} · ref {shortRef(journal.submission.operationKey)}</p>
      {pending && journal.status !== "rejected" ? <PressButton className="mt-sm" busy={busy} disabled={busy || blocked} onClick={() => void send(true)}>Check and send again</PressButton> : null}
      {journal.status === "rejected" ? <PressButton className="mt-sm" disabled={busy || blocked} onClick={() => { const receiptId = journal.submission.receiptId; if (clear()) refresh(receiptId); }}>Clear and reload receipts</PressButton> : null}</div> : null}
    {form ? <ActionIsland key={`${form.row.receiptId}:${chosen === form.row.receiptId}`} defaultOpen={chosen === form.row.receiptId} label="Correct a receipt" title="Correct a receipt" dirty={Boolean(pending)} blockedMessage="Clear the refused correction before closing this.">
      <p className="break-words text-control">{form.row.producerName} {form.row.wineName} · {bottles(form.row.packageCount, form.row.packageVolumeMl)} · {formatVenueTime(form.row.receivedAt) ?? "time not recorded"} · ref {shortRef(form.row.receiptId)}</p>
      <p className="mt-xs text-control text-grey">The original receipt stays in the history. A delivery can’t be corrected here once any of it is opened, used or moved to another place.</p>
      <p className="mt-xs text-control">{countNotice(form.mode, form.candidate && form.candidate.packageId === form.row.packageId)}</p>
      <label className="mt-md block text-control">What needs to happen<SelectField className={INPUT} value={form.mode} disabled={locked} onChange={(event) => edit({ mode: event.target.value as "reverse" | "replace" })}><option value="reverse">Take it back out of stock</option>{canReplace ? <option value="replace">Take it back out and add the right wine instead</option> : null}</SelectField></label>
      {form.mode === "replace" ? <ReplacementFields key={form.row.receiptId} draft={form} locked={locked || !canReplace} candidate={candidate} search={search} original={original} edit={edit} /> : null}
      <label className="mt-sm block text-control">Why it’s being corrected<input className={INPUT} maxLength={1000} disabled={locked} value={form.reason} aria-describedby="correction-reason-seen" onChange={(event) => edit({ reason: event.target.value })} /></label><p id="correction-reason-seen" className="mt-xs text-control text-grey">Kept with the receipt. Everyone who can see receipts here can read it.</p><label className="mt-sm block text-control">Invoice or reference<input className={INPUT} maxLength={400} disabled={locked} value={form.sourceRef} onChange={(event) => edit({ sourceRef: event.target.value })} /></label><PressButton className="mt-md" tone="primary" busy={busy} disabled={locked || checking || !canCorrect || (form.mode === "replace" && !canReplace)} onClick={() => void send()}>Save correction</PressButton>
    </ActionIsland> : null}<p ref={status} tabIndex={-1} role="status" className={`text-control ${journal?.status === "confirmed" || busy ? "text-ink-soft" : "text-risk-ink"}`}>{notice}</p>{blocked ? <PressButton onClick={() => retain(state)}>Try saving on this device again</PressButton> : null}
  </section>{children?.(correct)}</>;
}
