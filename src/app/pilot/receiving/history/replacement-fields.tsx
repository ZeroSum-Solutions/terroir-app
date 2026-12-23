"use client";
import { useEffect, useRef, useState } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import type { CorrectionState } from "@/domains/pilot/receiving/correction-recovery";
import { replacementWarnings } from "@/domains/pilot/receiving/replacement-check";
import { canChoose, isListedTwice, isTruncatedLookup, LISTED_TWICE, type LookupCandidateView, type LookupOutcome } from "../receiving-api";
import { vintageLabel } from "../receiving-results";
import { INPUT } from "../receiving-styles";
import type { KnownCosts } from "./history-view";

type Draft = NonNullable<CorrectionState["draft"]>;

const wineWords = (wine: LookupCandidateView) => `${wine.producerName} ${wine.wineName} · ${vintageLabel(wine)} · ${wine.packageKind} · ${wine.volumeMl} ml`;

function answerWords(outcome: LookupOutcome): string {
  if (outcome.kind === "error") return outcome.message;
  if (outcome.kind === "context") return outcome.state.kind === "signed-out" ? "You’re signed out. Sign in again to search." : "You can’t search this venue’s wines right now.";
  const { result } = outcome;
  if (result.kind === "not_found") return "No wine in the catalog matches. Check the spelling, or ask an owner to add it.";
  if (result.kind === "exact") return "1 wine matches. Check it before you choose it.";
  if (isTruncatedLookup(result)) return "Too many wines match. Add the producer, vintage or size.";
  if (result.reason === "duplicate_identity") return "The catalog lists this wine more than once, so none can be chosen here. Ask an owner to merge them.";
  return `${result.candidates.length === 1 ? "1 wine matches" : `${result.candidates.length} wines match`}. ${result.candidates.some((wine) => canChoose(result, wine)) ? "Choose the one that arrived." : "None of them can be chosen here."}`;
}

/** Its own search: it never touches the wine, count or invoice of a receipt being entered above. */
function WineSearch({ disabled, search, onUse, onAnswer, onChoose }: { disabled: boolean; /** Someone types or searches here. */ onUse: () => void; onAnswer: (outcome: LookupOutcome) => void; search: (text: string) => Promise<LookupOutcome>; onChoose: (wine: LookupCandidateView) => void }) {
  const [text, setText] = useState(""); const [busy, setBusy] = useState(false); const [outcome, setOutcome] = useState<LookupOutcome | null>(null);
  const asked = useRef(0);
  /** What is typed is what the results answer: another word makes the last answer, or one still coming, wrong. */
  function change(value: string) { onUse(); asked.current += 1; setText(value); setBusy(false); setOutcome(null); }
  useEffect(() => () => { asked.current += 1; }, []);
  async function find() {
    if (!text.trim() || busy || disabled) return;
    onUse(); const turn = asked.current += 1; setBusy(true); setOutcome(null);
    const answer = await search(text.trim());
    if (turn === asked.current) { setBusy(false); setOutcome(answer); onAnswer(answer); }
  }
  const result = outcome?.kind === "result" ? outcome.result : null;
  const wines = result?.kind === "exact" ? [result.candidate] : result?.kind === "ambiguous" ? result.candidates : [];
  return <form role="search" aria-label="Right wine" className="mt-sm" onSubmit={(event) => { event.preventDefault(); void find(); }}>
    <label className="block text-control">Find the right wine<input className={INPUT} type="search" maxLength={200} autoComplete="off" disabled={disabled} value={text} onChange={(event) => change(event.target.value)} /></label>
    <PressButton type="submit" className="mt-sm" busy={busy} disabled={disabled || !text.trim()}>Find wine</PressButton>
    <p role="status" className="mt-xs text-control text-ink-soft">{busy ? "Searching…" : outcome ? answerWords(outcome) : ""}</p>
    {wines.length ? <ul aria-label="Wines that match" className="mt-sm grid gap-sm">{wines.map((wine) => <li key={wine.approvalId} className="min-w-0 rounded-card border border-rule p-sm">
      <p className="break-words text-control">{wineWords(wine)}</p>
      {result?.kind === "ambiguous" && result.reason === "no_exact_identity" && isListedTwice(result, wine) ? <p className="mt-xs text-body-sm text-ink-soft">{LISTED_TWICE}</p> : null}
      {canChoose(result, wine) ? <PressButton className="mt-xs" disabled={disabled} aria-label={`Use this wine: ${wineWords(wine)}`} onClick={() => { setOutcome(null); setText(""); onChoose(wine); }}>Use this wine</PressButton> : null}</li>)}</ul> : null}
  </form>;
}

/** The replacement half of the correction form: the right wine, how many, and what to look at again. */
export function ReplacementFields({ draft, locked, asking, onAsking, candidate, search, original, edit }: { draft: Draft; locked: boolean;
  /** The catalog is being asked about the receiving form’s wine, so the right wine isn’t settled yet. */ asking: boolean; onAsking: (asking: boolean) => void;
  /** The wine chosen in the receiving form, offered as a shortcut. */
  candidate: LookupCandidateView | null; search?: (text: string) => Promise<LookupOutcome>;
  /** The costs this person may see on the original. Empty for someone who may not see any: nothing about costs is then said. */
  original: KnownCosts | "reading"; edit: (patch: Partial<Draft>) => void }) {
  const chosen = useRef<HTMLParagraphElement>(null);
  const [notice, setNotice] = useState("");
  /** Raised by every choice and every search. An answer about the receiving form’s wine counts only while nothing newer was done. */
  const turn = useRef(0);
  /** The form as it is now: other fields may be typed in while an answer is on its way. */
  const now = useRef({ draft, edit, onAsking }); useEffect(() => { now.current = { draft, edit, onAsking }; });
  const newTurn = () => { now.current.onAsking(false); return turn.current += 1; };
  useEffect(() => () => { turn.current += 1; now.current.onAsking(false); }, []);
  const choose = (wine: LookupCandidateView) => { newTurn(); setNotice(""); now.current.edit({ candidate: wine }); chosen.current?.focus(); };
  /** The wine chosen here may have got a copy in the catalog since. It then has to be chosen again. */
  function onAnswer(outcome: LookupOutcome) {
    const wine = now.current.draft.candidate, result = outcome.kind === "result" ? outcome.result : null;
    if (wine && result?.kind === "ambiguous" && result.candidates.some((item) => item.canonicalIdentity === wine.canonicalIdentity) && isListedTwice(result, wine)) { now.current.edit({ candidate: null }); setNotice(LISTED_TWICE); }
  }
  /** The receiving form may hold a wine from an earlier visit, so the catalog is asked about it first. */
  async function takeFromForm(wine: LookupCandidateView) {
    if (search) {
      const mine = newTurn(); onAsking(true); setNotice(""); const outcome = await search(wine.canonicalIdentity);
      if (mine !== turn.current) return;
      onAsking(false);
      if (outcome.kind !== "result" || outcome.result.kind !== "exact" || outcome.result.candidate.approvalId !== wine.approvalId) {
        setNotice(outcome.kind === "result" && outcome.result.kind === "exact" ? "That wine’s entry in the catalog changed. Find it here instead." : answerWords(outcome)); return;
      }
    }
    choose(wine);
  }
  const warnings = replacementWarnings({ original: draft.row, replacement: draft.candidate, packageCount: draft.packageCount, costs: typeof original === "string" ? [] : original });
  if (original === "unread") warnings.push("We couldn’t check the original for a recorded cost. A replacement is always saved without one.");
  return <>
    <p className="mt-sm text-control">The original is taken out and the right wine goes in. Both are saved together, or neither is.</p>
    {search ? <WineSearch disabled={locked} search={search} onUse={newTurn} onAnswer={onAnswer} onChoose={choose} /> : null}
    {candidate && candidate.approvalId !== draft.candidate?.approvalId ? <PressButton className="mt-sm" busy={asking} disabled={locked || asking} onClick={() => void takeFromForm(candidate)}>Use the wine chosen in the receiving form</PressButton> : null}
    <p role="status" className="mt-xs break-words text-control text-risk-ink">{notice}</p>
    <p ref={chosen} tabIndex={-1} className="mt-sm break-words text-control focus-ring">Right wine: {draft.candidate ? wineWords(draft.candidate) : "none chosen yet"}</p>
    <label className="mt-sm block text-control">How many packages<input className={INPUT} type="text" inputMode="numeric" maxLength={10} disabled={locked} value={draft.packageCount} onChange={(event) => edit({ packageCount: event.target.value })} /></label>
    <div role="status">{original === "reading" ? <p className="mt-sm text-control">Checking the original for a recorded cost… You can save once that’s done.</p> : null}{warnings.length ? <><p className="mt-sm text-control font-medium text-risk-ink">Check before you save</p>
      <ul className="mt-xs list-disc space-y-xs pl-md text-control">{warnings.map((warning) => <li key={warning} className="break-words">{warning}</li>)}</ul></> : null}</div>
  </>;
}
