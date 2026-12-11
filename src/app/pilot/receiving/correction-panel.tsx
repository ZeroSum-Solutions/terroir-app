"use client";
import { startTransition, useEffect, useRef, useState } from "react";
import { ActionIsland } from "@/components/terroir-ui/action-island";
import { PressButton } from "@/components/terroir-ui/press-button";
import { correctionSubmissionSchema, type ReceiptHistoryRow } from "@/domains/pilot/receiving/history";
import { readCorrectionState, saveCorrectionState, beginCorrectionOperation,advanceCorrectionOutcome,clearCorrectionOperation,type CorrectionState } from "@/domains/pilot/receiving/correction-recovery";
import { receivingScopeSchema, type ReceivingScope } from "@/domains/pilot/receiving/review-draft";
import { submitCorrection } from "./history-api";
import type { LookupCandidateView } from "./receiving-api";
import { INPUT } from "./receiving-styles";
export function CorrectionPanel({ scope, rows, canCorrect, canReplace, candidate, refresh }: { scope: ReceivingScope; rows: ReceiptHistoryRow[]; canCorrect: boolean; canReplace: boolean;
  candidate: LookupCandidateView | null; refresh: () => void }) {
  const [state, setState] = useState<CorrectionState>({ version: 1, scope, draft: null, journal: null });
  const [blocked, setBlocked] = useState(true); const [busy, setBusy] = useState(false); const [notice, setNotice] = useState(""); const busyRef = useRef(false); const generation = useRef(0);
  const scopeKey = JSON.stringify(receivingScopeSchema.parse(scope));
  useEffect(() => { generation.current += 1; try { const restored = readCorrectionState(scope); startTransition(() => { setState(restored); setBlocked(false); }); }
    catch { startTransition(() => { setBlocked(true); setNotice("Correction recovery cannot be read. No correction can start."); }); }
    return () => { generation.current += 1; };
  // Scope is fully represented by the canonical primitive key.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopeKey]);
  useEffect(() => { const guard = (event: Event) => { if (blocked) event.preventDefault(); };
    window.addEventListener("terroir:workspace-navigation", guard); return () => window.removeEventListener("terroir:workspace-navigation", guard);
  }, [blocked]);
  function restoreStored(){try{setState(readCorrectionState(scope));return true;}catch{setBlocked(true);return false;}}
  function retain(next: CorrectionState): boolean { const saved = saveCorrectionState(next);const restored=restoreStored();setBlocked(!saved||!restored);
    if (!saved) setNotice("The correction could not be retained. No request was sent."); return saved; }
  function clear(draft?:CorrectionState["draft"]){if(!state.journal)return false;const cleared=clearCorrectionOperation(scope,state.journal,draft);if(!cleared){restoreStored();setNotice("The retained correction changed. Review its current receipt before clearing.");return false;}setState(cleared);return true;}
  function select(row:ReceiptHistoryRow){const draft={row,mode:"reverse" as const,reason:"",sourceRef:row.sourceRef,packageCount:String(row.packageCount),candidate:null};if(state.journal)clear(draft);else retain({...state,draft});}
  const pending = state.journal && state.journal.status !== "confirmed";
  const locked = busy || blocked || Boolean(pending);
  function edit(patch: Partial<NonNullable<CorrectionState["draft"]>>) { if (state.draft && !locked) retain({ ...state, draft: { ...state.draft, ...patch } }); }
  async function send(retry = false) {
    if (busyRef.current || blocked) return;
    let journal = state.journal;
    if (!retry) {
      if (!state.draft || pending || !canCorrect || (state.draft.mode === "replace" && !canReplace)) return;
      try { const draft = state.draft; const count = draft.packageCount;
        if (draft.mode === "replace" && (!draft.candidate || !/^[0-9]{1,10}$/.test(count))) throw new Error("invalid_replacement");
        const submission = correctionSubmissionSchema.parse({ mode: draft.mode, operationKey: crypto.randomUUID(), expectedActorUserId: scope.actorUserId,
          receiptId: draft.row.receiptId, reason: draft.reason.trim(), sourceRef: draft.sourceRef.trim(), ...(draft.mode === "replace" ? { replacement: {
            approvalId: draft.candidate!.approvalId, packageId: draft.candidate!.packageId, packageCount: Number(count), packageVolumeMl: draft.candidate!.volumeMl } } : {}) });
        journal = { submission, canonicalSubmission: JSON.stringify(submission), label: draft.row, replacementLabel: draft.mode === "replace" ? draft.candidate : null, status: "uncertain" };
      } catch { setNotice("Review the reason, reference and replacement package/quantity."); return; }
    }
    if (!journal || journal.status === "confirmed") return;
    const frozen=beginCorrectionOperation({...state,journal:{...journal,status:"uncertain"}},state.journal);
    if(!frozen?.journal){restoreStored();setNotice("The retained correction changed. Review its current receipt before sending.");return;}
    setState(frozen);journal=frozen.journal;if(journal.status!=="uncertain")return;
    busyRef.current = true; setBusy(true); setNotice("Submitting the exact retained correction…"); const epoch = generation.current;
    const outcome = await submitCorrection(scope, journal.submission);
    const access=outcome.kind!=="confirmed"&&outcome.access;
    const next=advanceCorrectionOutcome(scope,journal.submission,{status:outcome.kind==="confirmed"?"confirmed":outcome.kind==="rejected"?"rejected":"uncertain",...(outcome.kind==="confirmed"?{result:outcome.result}:{})});busyRef.current=false;
    if (epoch !== generation.current) return; setBusy(false); if(next)setState(next);else restoreStored();setBlocked(!next);
    setNotice(!next ? "Keep the retained attempt. Its receipt could not be saved here." : next.journal?.status === "confirmed" ? "Correction recorded with a matching receipt. Original history is preserved."
      : next.journal?.status === "rejected" ? "Correction rejected. Stock may have been consumed; review history before a new attempt."
        : access ? "Correction access is unavailable. The original attempt stays retained; restore this account and grant before checking its receipt."
          : "Response uncertain. Check the receipt by retrying this exact correction.");
    if (next?.journal?.status === "confirmed" || next?.journal?.status === "rejected" || access) refresh();
  }
  return <section aria-label="Receipt corrections"><h3 className="font-serif text-subheading">Correct a receipt</h3><p className="mt-xs text-control text-grey">Your account needs receipt correction access. Stock already opened or consumed cannot be corrected here.</p>
    {!canCorrect ? <p className="mt-sm text-control">Correction rights are not assigned.</p> : <div className="mt-sm flex flex-wrap gap-sm">{rows.filter((row) => !row.reversed).map((row) => <PressButton key={row.receiptId} disabled={locked} onClick={() => select(row)}>Review correction for {row.receiptId}</PressButton>)}</div>}
    {state.journal ? <div className="mt-md rounded-card border border-edge p-md"><p className="text-control">{state.journal.label.producerName} {state.journal.label.wineName} · original receipt {state.journal.label.receiptId}</p><p className="mt-xs break-all text-control">Operation {state.journal.submission.operationKey} · {state.journal.status}</p><p className="mt-xs text-control">{state.journal.submission.mode} · {state.journal.submission.sourceRef} · {state.journal.submission.reason}</p>{state.journal.submission.mode === "replace" ? <p className="mt-xs break-all text-control">{state.journal.replacementLabel?.producerName} {state.journal.replacementLabel?.wineName} · replacement package {state.journal.submission.replacement.packageId} · {state.journal.submission.replacement.packageCount} packages of {state.journal.submission.replacement.packageVolumeMl} ml</p> : null}{pending ? <PressButton className="mt-sm" busy={busy} disabled={busy || blocked} onClick={() => void send(true)}>Check receipt / retry exact correction</PressButton> : null}{state.journal.status === "rejected" ? <PressButton className="mt-sm" disabled={busy || blocked} onClick={() => { if (clear()) refresh(); }}>Clear rejected correction and refresh history</PressButton> : null}</div> : null}
    {state.draft ? <ActionIsland label="Review correction details" title="Append; preserve the original receipt" dirty={Boolean(pending)} blockedMessage="Check the retained correction receipt before closing.">
      <p className="break-all text-control">Original {state.draft.row.producerName} {state.draft.row.wineName} · {state.draft.row.packageCount} packages of {state.draft.row.packageVolumeMl} ml · {state.draft.row.receiptId}</p>
      <label className="mt-md block text-control">Correction action<select className={INPUT} value={state.draft.mode} disabled={locked} onChange={(event) => edit({ mode: event.target.value as "reverse" | "replace" })}><option value="reverse">Reverse original receipt</option>{canReplace ? <option value="replace">Reverse and receive replacement atomically</option> : null}</select></label>
      {state.draft.mode === "replace" ? <><p className="mt-sm text-control">Search and review an approved package in the receiving form, then use it here. Original and replacement commit in one receipt transaction.</p><PressButton className="mt-sm" disabled={locked || !candidate || !canReplace} onClick={() => edit({ candidate })}>Use currently reviewed approved package</PressButton><p className="mt-sm text-control">Replacement: {state.draft.candidate ? `${state.draft.candidate.producerName} ${state.draft.candidate.wineName} · ${state.draft.candidate.volumeMl} ml · ${state.draft.candidate.packageId}` : "Choose an approved package"}</p><label className="mt-sm block text-control">Replacement whole packages<input className={INPUT} type="text" inputMode="numeric" maxLength={10} disabled={locked} value={state.draft.packageCount} onChange={(event) => edit({ packageCount: event.target.value })} /></label></> : null}
      <label className="mt-sm block text-control">Correction reason<input className={INPUT} maxLength={1000} disabled={locked} value={state.draft.reason} onChange={(event) => edit({ reason: event.target.value })} /></label><label className="mt-sm block text-control">Correction reference<input className={INPUT} maxLength={400} disabled={locked} value={state.draft.sourceRef} onChange={(event) => edit({ sourceRef: event.target.value })} /></label><PressButton className="mt-md" tone="primary" busy={busy} disabled={locked || !canCorrect || (state.draft.mode === "replace" && !canReplace)} onClick={() => void send()}>Retain and append correction</PressButton>
    </ActionIsland> : null}<p role="status" className="mt-sm text-control text-risk-ink">{notice}</p>{blocked ? <PressButton onClick={() => retain(state)}>Retry retaining correction recovery</PressButton> : null}</section>;
}
