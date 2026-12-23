"use client";
import { useEffect, useRef, useState } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import type { CorrectionState } from "@/domains/pilot/receiving/correction-recovery";
import { replacementWarnings } from "@/domains/pilot/receiving/replacement-check";
import { isTruncatedLookup, type LookupCandidateView, type LookupOutcome } from "../receiving-api";
import { vintageLabel } from "../receiving-results";
import { INPUT } from "../receiving-styles";
import type { KnownCosts } from "./history-view";

type Draft = NonNullable<CorrectionState["draft"]>;
/** Costs of the original, for a person who may see them. They stay in memory: the draft and the sent record never hold one. */
export type OriginalCosts = { known: (receiptId: string) => KnownCosts | undefined; read: (receiptId: string, signal: AbortSignal) => Promise<KnownCosts> };

const wineWords = (wine: LookupCandidateView) => `${wine.producerName} ${wine.wineName} · ${vintageLabel(wine)} · ${wine.packageKind} · ${wine.volumeMl} ml`;

function answerWords(outcome: LookupOutcome): string {
  if (outcome.kind === "error") return outcome.message;
  if (outcome.kind === "context") return outcome.state.kind === "signed-out" ? "You’re signed out. Sign in again to search." : "You can’t search this venue’s wines right now.";
  const { result } = outcome;
  if (result.kind === "not_found") return "No wine in the catalog matches. Check the spelling, or ask an owner to add it.";
  if (result.kind === "exact") return "1 wine matches. Check it before you choose it.";
  if (isTruncatedLookup(result)) return "Too many wines match. Add the producer, vintage or size.";
  if (result.reason === "duplicate_identity") return "The catalog lists this wine more than once, so none can be chosen here. Ask an owner to merge them.";
  return `${result.candidates.length === 1 ? "1 wine matches" : `${result.candidates.length} wines match`}. Choose the one that arrived.`;
}

/** Its own search: it never touches the wine, count or invoice of a receipt being entered above. */
function WineSearch({ disabled, search, onChoose }: { disabled: boolean; search: (text: string) => Promise<LookupOutcome>; onChoose: (wine: LookupCandidateView) => void }) {
  const [text, setText] = useState(""); const [busy, setBusy] = useState(false); const [outcome, setOutcome] = useState<LookupOutcome | null>(null);
  const asked = useRef(0);
  useEffect(() => () => { asked.current += 1; }, []);
  async function find() {
    if (!text.trim() || busy || disabled) return;
    const turn = asked.current += 1; setBusy(true); setOutcome(null);
    const answer = await search(text.trim());
    if (turn === asked.current) { setBusy(false); setOutcome(answer); }
  }
  const result = outcome?.kind === "result" ? outcome.result : null;
  const wines = result?.kind === "exact" ? [result.candidate] : result?.kind === "ambiguous" ? result.candidates : [];
  const choosable = result?.kind === "exact" || (result?.kind === "ambiguous" && result.reason === "no_exact_identity" && !isTruncatedLookup(result));
  return <form role="search" aria-label="Right wine" className="mt-sm" onSubmit={(event) => { event.preventDefault(); void find(); }}>
    <label className="block text-control">Find the right wine<input className={INPUT} type="search" maxLength={200} autoComplete="off" disabled={disabled} value={text} onChange={(event) => setText(event.target.value)} /></label>
    <PressButton type="submit" className="mt-sm" busy={busy} disabled={disabled || !text.trim()}>Find wine</PressButton>
    <p role="status" className="mt-xs text-control text-ink-soft">{busy ? "Searching…" : outcome ? answerWords(outcome) : ""}</p>
    {wines.length ? <ul aria-label="Wines that match" className="mt-sm grid gap-sm">{wines.map((wine) => <li key={wine.approvalId} className="min-w-0 rounded-card border border-rule p-sm">
      <p className="break-words text-control">{wineWords(wine)}</p>
      {choosable ? <PressButton className="mt-xs" disabled={disabled} aria-label={`Use this wine: ${wineWords(wine)}`} onClick={() => { setOutcome(null); setText(""); onChoose(wine); }}>Use this wine</PressButton> : null}</li>)}</ul> : null}
  </form>;
}

function useOriginalCosts(receiptId: string, costs: OriginalCosts | null): KnownCosts {
  const [read, setRead] = useState<{ receiptId: string; costs: KnownCosts } | null>(null);
  const known = costs?.known(receiptId), fetchOne = known === undefined ? costs?.read : undefined;
  useEffect(() => {
    if (!fetchOne) return;
    const controller = new AbortController();
    void fetchOne(receiptId, controller.signal).catch((): KnownCosts => "unread")
      .then((found) => { if (!controller.signal.aborted) setRead({ receiptId, costs: found }); });
    return () => controller.abort();
  }, [receiptId, fetchOne]);
  if (!costs) return [];
  return known ?? (read?.receiptId === receiptId ? read.costs : []);
}

/** The replacement half of the correction form: the right wine, how many, and what to look at again. */
export function ReplacementFields({ draft, locked, candidate, search, costs, edit }: { draft: Draft; locked: boolean;
  /** The wine chosen in the receiving form, offered as a shortcut. */
  candidate: LookupCandidateView | null; search?: (text: string) => Promise<LookupOutcome>;
  /** Null for a person who may not see costs: nothing about costs is then said. */
  costs: OriginalCosts | null; edit: (patch: Partial<Draft>) => void }) {
  const original = useOriginalCosts(draft.row.receiptId, costs); const chosen = useRef<HTMLParagraphElement>(null);
  const choose = (wine: LookupCandidateView) => { edit({ candidate: wine }); chosen.current?.focus(); };
  const warnings = replacementWarnings({ original: draft.row, replacement: draft.candidate, packageCount: draft.packageCount, costs: original === "unread" ? [] : original });
  if (original === "unread") warnings.push("We couldn’t check the original for a recorded cost. A replacement is always saved without one.");
  return <>
    <p className="mt-sm text-control">The original is taken out and the right wine goes in. Both are saved together, or neither is.</p>
    {search ? <WineSearch disabled={locked} search={search} onChoose={choose} /> : null}
    {candidate && candidate.approvalId !== draft.candidate?.approvalId ? <PressButton className="mt-sm" disabled={locked} onClick={() => choose(candidate)}>Use the wine chosen in the receiving form</PressButton> : null}
    <p ref={chosen} tabIndex={-1} className="mt-sm break-words text-control focus-ring">Right wine: {draft.candidate ? wineWords(draft.candidate) : "none chosen yet"}</p>
    <label className="mt-sm block text-control">How many packages<input className={INPUT} type="text" inputMode="numeric" maxLength={10} disabled={locked} value={draft.packageCount} onChange={(event) => edit({ packageCount: event.target.value })} /></label>
    <div role="status">{warnings.length ? <><p className="mt-sm text-control font-medium text-risk-ink">Check before you save</p>
      <ul className="mt-xs list-disc space-y-xs pl-md text-control">{warnings.map((warning) => <li key={warning} className="break-words">{warning}</li>)}</ul></> : null}</div>
  </>;
}
