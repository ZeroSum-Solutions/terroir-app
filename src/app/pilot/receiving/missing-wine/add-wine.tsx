"use client";
import { useEffect, useRef, useState } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { addWinesResultSchema, type WineLine } from "@/domains/setup/onboarding-contract";
import { readDraft, requestKeyFor, saveDraft, sendSetup, settleRequestKey, useAnswerGuard, useLeaveGuard } from "../../setup/setup-api";
import { WineLineForm, type WineLineFields } from "../../setup/wine-line-form";
import { lookupProduct, type LookupCandidateView, type PilotScopeView } from "../receiving-api";
import { AskOwner } from "./ask-owner";
import { pickAdded, queryFor, type AddedWine, type MissingWineFacts } from "./details";

/** Puts the wine on the entry it was added for. Answers why not, in plain words, when it can't. */
export type UseAdded = (candidate: LookupCandidateView) => string | null;

/** Typing is kept for one wine: another search or another row never starts from it. */
export function typedFields(account: string, slot: string, words: string): WineLineFields | null {
  try {
    const kept = JSON.parse(readDraft(account, slot) ?? "null") as { words?: unknown; fields?: Record<string, unknown> } | null;
    if (kept?.words !== words || !kept.fields) return null;
    const { producer, wine, vintage, size } = kept.fields;
    return [producer, wine, vintage, size].every((value) => typeof value === "string") ? { producer, wine, vintage, size } as WineLineFields : null;
  } catch { return null; }
}

/**
 * The owner's form for one missing wine. It only adds the wine to the venue's wine list; then the normal lookup finds
 * it, and it is chosen for the same entry. Nothing is received here.
 */
export function AddWine({ scope, account, slot, facts, locked, onAdded }: { scope: PilotScopeView; account: string; slot: string; facts: MissingWineFacts; locked: boolean; onAdded: UseAdded }) {
  const [initial] = useState<WineLineFields>(() => typedFields(account, slot, facts.words) ?? { producer: facts.named?.producer ?? "", wine: facts.named?.wine ?? "", vintage: "", size: "" });
  const [busy, setBusy] = useState(false), [message, setMessage] = useState<string | null>(null), [added, setAdded] = useState<AddedWine | null>(null), [denied, setDenied] = useState(false);
  const guard = useAnswerGuard(), latest = useRef({ onAdded, locked });
  useEffect(() => { latest.current = { onAdded, locked }; });
  useLeaveGuard(busy);
  const { businessId, venueId } = scope;

  async function add(line: WineLine) {
    if (busy || locked) return;
    const body = { businessId, venueId, wines: [line] }, current = guard();
    setBusy(true); setMessage(null); setDenied(false);
    const sent = await sendSetup("/api/pilot/setup/wines", addWinesResultSchema, { body: { requestKey: requestKeyFor(account, slot, body), ...body } });
    if (!current()) return;
    settleRequestKey(account, slot, sent);
    const wine = sent.ok && sent.data.businessId === businessId && sent.data.venueId === venueId && sent.data.wines.length === 1 ? sent.data.wines[0] : null;
    if (!wine) { setBusy(false); setDenied(!sent.ok && sent.status === 403); setMessage(`${sent.ok ? "Terroir sent an answer this page can’t read. Add the wine again: it is never listed twice." : sent.message} Your delivery numbers are unchanged.`); return; }
    setAdded(wine);
    await choose(wine, current);
  }
  async function choose(wine: AddedWine, current = guard()) {
    setBusy(true); setMessage(null);
    const outcome = await lookupProduct(scope, queryFor(wine));
    if (!current()) return;
    setBusy(false);
    if (outcome.kind === "context") { setMessage("Your sign-in or access changed, so it couldn’t be looked up. Reload this page."); return; }
    if (outcome.kind === "error") { setMessage(`It couldn’t be looked up yet. ${outcome.message}`); return; }
    const candidate = pickAdded(outcome.result, wine);
    if (candidate === "twice") { setMessage("The wine list has this wine twice, so it can’t be chosen until the two are merged."); return; }
    if (!candidate) { setMessage("The search doesn’t show it yet. Look again in a moment."); return; }
    if (latest.current.locked) { setMessage("Something else is being saved. Choose it once that is done."); return; }
    const refused = latest.current.onAdded(candidate);
    if (refused) { setMessage(refused); return; }
    saveDraft(account, slot, null);
  }

  if (added) return <div className="space-y-sm">
    <p role="status" className="break-words text-control">{added.producer} {added.wine} is on the wine list at {scope.venueName}. Nothing was added to stock.</p>
    {message ? <p role="alert" className="break-words text-control text-risk-ink">{message} Your delivery numbers are unchanged.</p> : null}
    <PressButton busy={busy} disabled={locked} onClick={() => void choose(added)}>{busy ? "Looking it up…" : "Choose it for this delivery"}</PressButton>
  </div>;
  return <div className="space-y-sm">
    <p className="break-words text-body-sm text-ink-soft">{facts.substituted ? "Type the wine that came, from its label." : facts.named ? "Check the names, then give the vintage and the size from the label." : "Type each part from the label. Keep the year and the size out of the names."} This only adds it to the wine list at {scope.venueName}. No bottles go into stock.</p>
    <WineLineForm disabled={busy || locked} onAdd={(line) => void add(line)}
      stated={{ initial, submitLabel: busy ? "Adding…" : "Add to the wine list", onChange: (fields) => saveDraft(account, slot, JSON.stringify({ words: facts.words, fields })) }} />
    {message ? <p role="alert" className="break-words text-control text-risk-ink">{message}</p> : null}
    {denied ? <AskOwner facts={facts} venueName={scope.venueName} locked={locked} /> : null}
  </div>;
}
