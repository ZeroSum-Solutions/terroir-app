"use client";
import { useRef } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { SelectField } from "@/components/terroir-ui/select-field";
import type { AdviceCandidate, AdviceResult as Result } from "@/domains/pilot/advice/contract";
import type { AdviceDraft } from "@/domains/pilot/advice/recovery";
import { explainWine } from "@/domains/wine-knowledge/find-wines";
import { venueTimeInSentence } from "../today/venue-time";
import { SHORTLIST_LIMIT, hasTooManyFacts } from "./shortlist";
import { INPUT, SUMMARY, exclusionWords, factsLine, needsFacts, noteWords, reasonWords, sourceKindLabel, tooManyFactsWords, wineLabel } from "./discovery-words";
import { GuideNote, SourceLines, WhyMatch } from "./why-match";

type Props = {
  open: boolean; /** What is typed in the search, so a dish needs typing once. */ search: string;
  draft: AdviceDraft | null; shortlist: AdviceCandidate[] | null; selectionIds: string[];
  hasConsent: boolean; busy: boolean; /** This request is on its way. */ asking: boolean; blocked: boolean;
  onChange: (patch: Partial<AdviceDraft>) => void; onConsent: (checked: boolean) => void; onEvaluate: () => void;
};

/**
 * The advice request. Rendered only when the advice service is connected, and kept closed until it is asked for.
 * Nothing is sent without the per-request tick, and the tick names what is shared and with whom.
 */
export function AdvicePanel(p: Props) {
  const chosen = p.selectionIds.length;
  const tooMany = p.shortlist?.filter(hasTooManyFacts) ?? [];
  const request = useRef<HTMLTextAreaElement>(null);
  const typed = p.search.trim();
  const canAsk = Boolean(p.shortlist?.length) && !tooMany.length;
  return <section id="discovery-advice" hidden={!p.open} aria-labelledby="discovery-advice-heading" className="mt-sm rounded-card bg-surface p-md">
    <h2 id="discovery-advice-heading" className="font-serif text-heading-sm">Advice on your wines</h2>
    <label className="mt-sm block">Advice for
      <SelectField aria-label="Advice for" className={INPUT} value={p.draft?.task ?? "pairing"} disabled={p.blocked || p.busy} onChange={e => p.onChange({ task: e.target.value as "pairing" | "occasion" })}>
        <option value="pairing">A dish</option>
        <option value="occasion">An occasion</option>
      </SelectField>
    </label>
    <label className="mt-sm block">The dish or occasion, and what the guest likes
      <textarea ref={request} aria-label="Dish or occasion" className={INPUT} maxLength={500} value={p.draft?.query ?? ""} disabled={p.blocked || p.busy} onChange={e => p.onChange({ query: e.target.value })} />
    </label>
    {typed && !p.draft?.query.trim() ? <PressButton className="mt-xs" disabled={p.blocked || p.busy} onClick={() => { p.onChange({ query: typed }); request.current?.focus(); }}>Use “{typed}” from the search</PressButton> : null}
    <details className="mt-sm text-control">
      <summary className={SUMMARY}>What will be shared · {chosen} of {SHORTLIST_LIMIT} wines</summary>
      {p.shortlist?.map(c => <div key={c.packageId} data-advice-package-id={c.packageId} className="mt-xs break-words">
        <p>{wineLabel(c)}</p>
        {c.evidence.map(e => <p key={e.assertionId} data-advice-assertion-id={e.assertionId}>{sourceKindLabel(e.sourceKind)} · noted {venueTimeInSentence(e.observedAt) ?? "on an unknown date"} · {factsLine(e.facts)}</p>)}
        {!c.evidence.length && <p>No wine facts recorded</p>}
      </div>)}
      <p className="mt-xs">The type of source and its date are shared; which label, tasting or document you named stays in Terroir. How long Typesafe JEV keeps a request is not known yet.</p>
    </details>
    {chosen === 0 && <p className="mt-sm text-control">Tick one to eight wines in the stock list. None are chosen for you.</p>}
    {p.shortlist === null && <p role="alert" className="mt-sm rounded-md bg-risk-wash px-sm py-xs text-control text-risk-ink">A chosen wine is no longer in stock here. Clear your choices and choose again.</p>}
    {tooMany.map(c => <p key={c.packageId} role="alert" className="mt-sm break-words rounded-md bg-risk-wash px-sm py-xs text-control text-risk-ink">{tooManyFactsWords(c)} Take it out of your choices to continue.</p>)}
    {chosen > 0 && <PressButton className="mt-sm" disabled={p.blocked || p.busy} onClick={() => p.onChange({ selectedPackageIds: [] })}>Clear chosen wines</PressButton>}
    <label className="mt-sm flex min-h-11 items-start gap-sm">
      <input type="checkbox" aria-label="Consent to share this request with Typesafe JEV" className="mt-xs size-5 shrink-0" checked={p.hasConsent} disabled={p.blocked || p.busy || !canAsk} onChange={e => p.onConsent(e.target.checked)} />
      <span>For this request only, share my request text exactly as typed, the names, vintages and sizes of the chosen wines, and their dated wine facts with Typesafe JEV. Terroir adds no costs, photos or locations.</span>
    </label>
    <PressButton tone="primary" size="lg" className="mt-sm w-full sm:w-auto" disabled={!p.hasConsent || !canAsk || !p.draft?.query.trim() || p.blocked || p.busy} onClick={p.onEvaluate}>{p.asking ? "Asking…" : "Get advice"}</PressButton>
    <p className="mt-sm text-control text-grey">You tick again for each request. If advice fails, the stock list still works.</p>
  </section>;
}

type ResultProps = { result: Result; recommended: AdviceCandidate | null | undefined; chosen: readonly AdviceCandidate[]; /** Every wine in stock, for the grape names they record. */ stock: readonly AdviceCandidate[]; query: string };

export function AdviceResult({ result, recommended, chosen, stock, query }: ResultProps) {
  const heading = result.status === "recommendation" ? "Suggestion" : result.status !== "manual_review" ? "Advice unavailable"
    : needsFacts(result.reason) ? "More wine facts needed" : "No clear suggestion";
  const label = (packageId: string) => { const wine = chosen.find(c => c.packageId === packageId); return wine ? wineLabel(wine) : "A chosen wine"; };
  return <section aria-live="polite" className="mt-sm rounded-card bg-surface p-md">
    <h2 className="text-control font-semibold">{heading}</h2>
    <p className={recommended ? "mt-xs break-words font-serif text-heading-sm" : "mt-xs break-words"}>{recommended ? wineLabel(recommended) : "No wine was ranked. Choose from the stock list yourself."}</p>
    <p className="mt-xs text-control">{reasonWords(result.reason)}{result.confidence !== null ? ` Confidence ${Math.round(result.confidence * 100)}%.` : ""}</p>
    {recommended ? <Support wine={recommended} assertionIds={result.supportingAssertionIds} stock={stock} query={query} /> : null}
    {result.excluded.length ? <div className="mt-sm text-control">
      <h3 className="font-medium">Chosen but not ranked</h3>
      <ul className="mt-xs space-y-xs">{result.excluded.map(e => <li key={e.packageId} className="break-words">{label(e.packageId)}: {exclusionWords(e.reason)}.</li>)}</ul>
    </div> : null}
    {result.notes.length ? <ul className="mt-sm space-y-xs text-control">{result.notes.map(n => <li key={`${n.packageId} ${n.reason}`} className="break-words">{label(n.packageId)}: {noteWords(n.reason)}.</li>)}</ul> : null}
    <p className="mt-xs text-control">A suggestion doesn&apos;t hold a bottle. Buying isn&apos;t available here.</p>
  </section>;
}

/** The records behind the service's choice. The service gives no reasons of its own, so none are claimed for it. */
function Support({ wine, assertionIds, stock, query }: { wine: AdviceCandidate; assertionIds: readonly string[]; stock: readonly AdviceCandidate[]; query: string }) {
  const { match, usesGuide, notUsed, unclear } = explainWine(wine, query, stock);
  const quoted = (words: readonly string[]) => [...new Set(words)].map(word => `“${word}”`).join(", ");
  const facts = wine.evidence.filter(e => assertionIds.includes(e.assertionId));
  return <div className="mt-sm text-control">
    <h3 className="font-medium">What your records say about it</h3>
    {facts.map(e => <p key={e.assertionId} className="mt-xs break-words">{factsLine(e.facts)}<SourceLines sources={[e]} /></p>)}
    <WhyMatch match={match} />
    {notUsed.length ? <p className="mt-xs break-words text-ink-soft">Not checked against your records: {quoted(notUsed)}.</p> : null}
    {unclear.length ? <p className="mt-xs break-words text-ink-soft">It isn’t clear whether the request wants {quoted(unclear)} or not, so your records weren’t checked for it.</p> : null}
    {usesGuide ? <GuideNote /> : null}
  </div>;
}
