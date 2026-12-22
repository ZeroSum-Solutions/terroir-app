"use client";
import { PressButton } from "@/components/terroir-ui/press-button";
import { SelectField } from "@/components/terroir-ui/select-field";
import type { AdviceCandidate, adviceResultSchema } from "@/domains/pilot/advice/contract";
import type { AdviceDraft } from "@/domains/pilot/advice/recovery";
import type { z } from "zod";
import { venueTimeInSentence } from "../today/venue-time";
import { SHORTLIST_LIMIT } from "./shortlist";
import { INPUT, factsLine, reasonWords, sourceKindLabel, wineLabel } from "./discovery-words";

type Result = z.infer<typeof adviceResultSchema>;
type Props = {
  draft: AdviceDraft | null; shortlist: AdviceCandidate[] | null; selectionIds: string[];
  hasConsent: boolean; busy: boolean; blocked: boolean;
  onChange: (patch: Partial<AdviceDraft>) => void; onConsent: (checked: boolean) => void; onEvaluate: () => void;
};

/**
 * The advice request. Rendered only when the advice service is connected.
 * Nothing is sent without the per-request tick, and the tick names what is shared and with whom.
 */
export function AdvicePanel(p: Props) {
  const chosen = p.selectionIds.length;
  return <section aria-labelledby="discovery-advice-heading" className="rounded-card border border-rule bg-surface p-md shadow-card">
    <h2 id="discovery-advice-heading" className="font-serif text-subheading">What are you serving?</h2>
    <label className="mt-sm block">Advice for
      <SelectField aria-label="Advice for" className={INPUT} value={p.draft?.task ?? "pairing"} disabled={p.blocked || p.busy} onChange={e => p.onChange({ task: e.target.value as "pairing" | "occasion" })}>
        <option value="pairing">A dish</option>
        <option value="occasion">An occasion</option>
      </SelectField>
    </label>
    <label className="mt-sm block">The dish or occasion, and what the guest likes
      <textarea aria-label="Dish or occasion" className={INPUT} maxLength={500} value={p.draft?.query ?? ""} disabled={p.blocked || p.busy} onChange={e => p.onChange({ query: e.target.value })} />
    </label>
    <details className="mt-sm text-control">
      <summary className="min-h-11 cursor-pointer py-xs">What will be shared · {chosen} of {SHORTLIST_LIMIT} wines</summary>
      {p.shortlist?.map(c => <div key={c.packageId} data-advice-package-id={c.packageId} className="mt-xs break-words">
        <p>{wineLabel(c)}</p>
        {c.evidence.map(e => <p key={e.assertionId} data-advice-assertion-id={e.assertionId}>{sourceKindLabel(e.sourceKind)} · noted {venueTimeInSentence(e.observedAt) ?? "on an unknown date"} · {factsLine(e.facts)}</p>)}
        {!c.evidence.length && <p>No wine facts recorded</p>}
      </div>)}
      <p className="mt-xs">The type of source and its date are shared; which label, tasting or document you named stays in Terroir. How long Typesafe JEV keeps a request is not known yet.</p>
    </details>
    {chosen === 0 && <p className="mt-sm text-control">Tick one to eight wines in the stock list. None are chosen for you.</p>}
    {p.shortlist === null && <p role="alert" className="mt-sm text-control text-risk-ink">A chosen wine is no longer in stock here. Clear your choices and choose again.</p>}
    {chosen > 0 && <PressButton className="mt-sm" disabled={p.blocked || p.busy} onClick={() => p.onChange({ selectedPackageIds: [] })}>Clear chosen wines</PressButton>}
    <label className="mt-sm flex min-h-11 items-start gap-sm">
      <input type="checkbox" aria-label="Consent to share this request with Typesafe JEV" className="mt-xs size-5 shrink-0" checked={p.hasConsent} disabled={p.blocked || p.busy || !p.shortlist?.length} onChange={e => p.onConsent(e.target.checked)} />
      <span>For this request only, share my request text, the names of the chosen wines and their dated wine facts with Typesafe JEV. No costs, photos or locations are sent.</span>
    </label>
    <PressButton tone="primary" className="mt-sm w-full sm:w-auto" disabled={!p.hasConsent || !p.shortlist?.length || !p.draft?.query.trim() || p.blocked || p.busy} onClick={p.onEvaluate}>{p.busy ? "Asking…" : "Get advice"}</PressButton>
    <p className="mt-sm text-control text-grey">You tick again for each request. If advice fails, the stock list still works.</p>
  </section>;
}

export function AdviceResult({ result, recommended }: { result: Result; recommended: AdviceCandidate | null | undefined }) {
  const heading = result.status === "recommendation" ? "Suggestion" : result.status !== "manual_review" ? "Advice unavailable"
    : result.reason === "missing_evidence" || result.reason === "conflicting_evidence" ? "More wine facts needed" : "No clear suggestion";
  return <section aria-live="polite" className="rounded-card border border-rule bg-surface p-md shadow-card">
    <h2 className="font-serif text-subheading">{heading}</h2>
    <p className="mt-xs break-words">{recommended ? wineLabel(recommended) : "No wine was ranked. Choose from the stock list yourself."}</p>
    <p className="mt-xs text-control">{reasonWords(result.reason)}{result.confidence !== null ? ` Confidence ${Math.round(result.confidence * 100)}%.` : ""}</p>
    <p className="mt-xs text-control">A suggestion doesn&apos;t hold a bottle. Buying isn&apos;t available here.</p>
  </section>;
}
