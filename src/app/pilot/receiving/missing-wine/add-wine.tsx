"use client";
import { useEffect, useRef, useState } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { addWinesResultSchema, type WineLine } from "@/domains/setup/onboarding-contract";
import { finishRequestKey, readDraft, requestKeyFor, saveDraft, sendSetup, settleRequestKey, useAnswerGuard, useLeaveGuard } from "../../setup/setup-api";
import { WineLineForm, type WineLineFields } from "../../setup/wine-line-form";
import { lookupProduct, type LookupCandidateView, type PilotScopeView } from "../receiving-api";
import { AskOwner } from "./ask-owner";
import { alreadyListed, pickAdded, queryFor, type ListedWine, type MissingWineFacts } from "./details";

/** Puts the wine on the entry it was added for. Answers why not, in plain words, when it can't. */
export type UseAdded = (candidate: LookupCandidateView) => string | null;

/** Typing is kept in the slot of one row or of the single search, and only for the same words. */
export function typedFields(account: string, slot: string, words: string): WineLineFields | null {
  try {
    const kept = JSON.parse(readDraft(account, slot) ?? "null") as { words?: unknown; fields?: Record<string, unknown> } | null;
    if (kept?.words !== words || !kept.fields) return null;
    const { producer, wine, vintage, size } = kept.fields;
    return [producer, wine, vintage, size].every((value) => typeof value === "string") ? { producer, wine, vintage, size } as WineLineFields : null;
  } catch { return null; }
}

type Props = {
  scope: PilotScopeView; account: string; slot: string; facts: MissingWineFacts; locked: boolean; busy: boolean; setBusy: (busy: boolean) => void;
  guard: ReturnType<typeof useAnswerGuard>; onAdded: UseAdded; onLeft: (message: string) => void;
  /** The form also goes away while the page checks who is signed in, so its going does not prove that something changed. */
  rechecks?: boolean;
};

/**
 * The owner's form for one missing wine. It first looks the wine up, because one the list has under another spelling
 * must not be listed twice. Then it only adds the wine to the venue's wine list, the normal lookup finds it, and it is
 * chosen for the same entry. Nothing is received here.
 */
export function AddWine({ scope, account, slot, facts, locked, busy, setBusy, guard, onAdded, onLeft, rechecks }: Props) {
  const [initial] = useState<WineLineFields>(() => typedFields(account, slot, facts.words) ?? { producer: facts.named?.producer ?? "", wine: facts.named?.wine ?? "", vintage: "", size: "" });
  const [message, setMessage] = useState<string | null>(null), [added, setAdded] = useState<ListedWine | null>(null), [denied, setDenied] = useState(false);
  const own = useAnswerGuard(), latest = useRef({ onAdded, locked });
  useEffect(() => { latest.current = { onAdded, locked }; });
  useLeaveGuard(busy);
  const { businessId, venueId } = scope, entry = facts.row ? `row ${facts.row.sourceRow}` : null;
  const why = `because ${entry ?? "the search"} changed ${rechecks ? "or this page was checked again" : "first"}.`;
  /** `here` while this form is on screen; `live` while the same person still has the screen it was on. */
  const watch = () => ({ here: own(), live: guard() });
  const unchosen = ({ producer, wine }: Pick<ListedWine, "producer" | "wine">) => `${producer} ${wine} is on the wine list now, but it was not chosen${entry ? ` for ${entry}` : ""}, ${why}`;
  function stop(words: string) { setBusy(false); setMessage(`${words} Your delivery numbers are unchanged.`); }

  async function add(line: WineLine) {
    if (busy || locked) return;
    const body = { businessId, venueId, wines: [line] }, { here, live } = watch(), name = `${line.producer} ${line.wine}`;
    setBusy(true); setMessage(null); setDenied(false);
    const before = await lookupProduct(scope, queryFor(line));
    if (!live()) return;
    if (!here()) { onLeft(`${name} was not added to the wine list, ${why}`); return; }
    if (before.kind === "context") { stop("Your sign-in or access changed, so nothing was sent. Reload this page."); return; }
    if (before.kind === "error") { stop(`The wine list couldn’t be checked for this wine, so nothing was sent. ${before.message}`); return; }
    const known = alreadyListed(before.result, line);
    if (known === "twice") { stop("The wine list already has this wine twice, so nothing was added. It can’t be chosen until the two are merged."); return; }
    if (known === "unchecked") { stop("Nothing was added. The wine list has too many wines whose names start like this one, so it couldn’t be checked whether this wine is there already. Use a shorter name."); return; }
    if (known && "alike" in known) { stop(`Nothing was added. The wine list has ${known.alike}, and the search can’t tell the two apart, so neither could be received. Check the names and the size.`); return; }
    if (known) {
      finishRequestKey(account, slot);
      const { producerName: producer, wineName: wine, vintageKind, vintageYear, volumeMl, packageId, approvalId } = known;
      setAdded({ producer, wine, vintageKind, vintageYear, volumeMl, packageId, approvalId }); setBusy(false); take(known); return;
    }
    const requestKey = requestKeyFor(account, slot, body), sent = await sendSetup("/api/pilot/setup/wines", addWinesResultSchema, { body: { requestKey, ...body } });
    if (!live()) return;
    settleRequestKey(account, slot, sent, requestKey);
    const wine = sent.ok && sent.data.businessId === businessId && sent.data.venueId === venueId && sent.data.wines.length === 1 ? sent.data.wines[0] : null;
    const refused = sent.ok ? "Terroir sent an answer this page can’t read. Add the wine again: it is never listed twice." : sent.message;
    if (!here()) { onLeft(wine ? unchosen(wine) : `${name}: ${refused}`); return; }
    if (!wine) { setDenied(!sent.ok && sent.status === 403); stop(refused); return; }
    setAdded(wine);
    await choose(wine, { here, live });
  }
  async function choose(wine: ListedWine, { here, live } = watch()) {
    setBusy(true); setMessage(null);
    const outcome = await lookupProduct(scope, queryFor(wine));
    if (!live()) return;
    if (!here()) { onLeft(unchosen(wine)); return; }
    setBusy(false);
    if (outcome.kind === "context") { setMessage("Your sign-in or access changed, so it couldn’t be looked up. Reload this page."); return; }
    if (outcome.kind === "error") { setMessage(`It couldn’t be looked up yet. ${outcome.message}`); return; }
    const candidate = pickAdded(outcome.result, wine);
    if (candidate === "twice") { setMessage("The wine list has this wine twice, so it can’t be chosen until the two are merged."); return; }
    if (candidate === "unchecked") { setMessage("The wine list has too many wines whose names start like this one, so it can’t be told apart from them and can’t be chosen here."); return; }
    if (!candidate) { setMessage("The search doesn’t show it yet. Look again in a moment."); return; }
    take(candidate);
  }
  function take(candidate: LookupCandidateView) {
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
    <p className="break-words text-body-sm text-ink-soft">{facts.substituted ? "Type the wine that came, from its label." : facts.named && !facts.named.wine ? "Type the wine’s name from the label, without the year or the size. Then give both."
      : facts.named ? "Check the names, then give the vintage and the size from the label." : "Type each part from the label. Keep the year and the size out of the names."} This only adds it to the wine list at {scope.venueName}. No bottles go into stock.</p>
    <WineLineForm disabled={busy || locked} onAdd={(line) => void add(line)}
      stated={{ initial, submitLabel: busy ? "Adding…" : "Add to the wine list", onChange: (fields) => saveDraft(account, slot, JSON.stringify({ words: facts.words, fields })) }} />
    {message ? <p role="alert" className="break-words text-control text-risk-ink">{message}</p> : null}
    {denied ? <AskOwner facts={facts} venueName={scope.venueName} locked={locked} /> : null}
  </div>;
}
