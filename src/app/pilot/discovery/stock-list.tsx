"use client";
import styles from "../service/pilot-flow.module.css";
import { PressButton } from "@/components/terroir-ui/press-button";
import { SelectField } from "@/components/terroir-ui/select-field";
import { packageWord } from "@/lib/pilot/package-words";
import type { AdviceCandidate } from "@/domains/pilot/advice/contract";
import { evidenceStatus } from "@/domains/pilot/advice/evaluate";
import { venueTimeInSentence } from "../today/venue-time";
import type { WineMatch, WineSearch } from "@/domains/wine-knowledge/find-wines";
import { listWords } from "@/domains/wine-knowledge/plain-words";
import { SHORTLIST_LIMIT, hasTooManyFacts, type EvidenceFilter } from "./shortlist";
import { ReadAs, SearchLimits } from "./search-summary";
import { WhyMatch } from "./why-match";
import { FILTER_OPTIONS, INPUT, evidenceWords, factsLine, plural, sourceKindLabel, wineLabel } from "./discovery-words";

export type Availability = { packageId: string; destination: string; checkedAt: string };

type Props = {
  stock: AdviceCandidate[]; visible: AdviceCandidate[]; nearest: AdviceCandidate[]; hidden: number; search: WineSearch | null; task: "pairing" | "occasion";
  adviceOn: boolean; canFilter: boolean; selectionIds: string[]; selectionNotice: string;
  query: string; filter: EvidenceFilter; busy: boolean; blocked: boolean;
  destination: "service" | "collection"; availability: Availability | null; canChooseForFacts: boolean;
  onQuery: (value: string) => void; onFilter: (value: EvidenceFilter) => void; onRefresh: () => void;
  onToggle: (c: AdviceCandidate) => void; onCheck: (c: AdviceCandidate) => void; onContinue: (c: AdviceCandidate) => void;
  onChooseForFacts: (c: AdviceCandidate) => void;
};

/** The wines in stock: search by name or dish, filter and the per-wine actions. Works whether or not advice is connected. */
export function StockList(p: Props) {
  const chosen = p.selectionIds.length;
  const missing = p.search?.nearest?.missing ?? [];
  const matches = new Map([...p.search?.matches ?? [], ...p.search?.nearest?.matches ?? []].map(m => [m.packageId, m]));
  const shown = missing.length
    ? `No match for ${listWords(missing, "or")}.${p.nearest.length ? ` ${plural(p.nearest.length, "wine comes", "wines come")} near.` : ""}` : `${plural(p.visible.length, "wine", "wines")} shown.`;
  const status = p.adviceOn
    ? `${shown} ${chosen} of ${SHORTLIST_LIMIT} chosen for advice. ${p.selectionNotice || (chosen === SHORTLIST_LIMIT ? "Remove a chosen wine to add another." : "Filtering keeps your choices.")}`
    : shown;
  return <section aria-labelledby="discovery-stock-heading">
    <div className="flex flex-wrap items-center justify-between gap-sm">
      <h2 id="discovery-stock-heading" className="font-serif text-subheading">In stock · {plural(p.stock.length, "wine", "wines")}</h2>
      <PressButton disabled={p.busy || p.blocked} onClick={p.onRefresh}>Refresh stock</PressButton>
    </div>
    <div className={`mt-sm grid gap-sm ${p.canFilter ? "sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]" : ""}`}>
      <label className="grid content-start gap-xs text-control">Search wines in stock
        <input type="search" aria-label="Search wines in stock" aria-describedby="discovery-search-help" maxLength={200} className={INPUT} value={p.query} disabled={p.busy} onChange={e => p.onQuery(e.target.value)} />
        <span id="discovery-search-help" className="text-ink-soft">A wine, vintage, grape, style or dish, such as “dry white” or “grilled lamb”.</span>
      </label>
      {p.canFilter ? <label className="grid content-start gap-xs text-control">Filter by wine facts
        <SelectField aria-label="Filter by wine facts" className={INPUT} value={p.filter} disabled={p.busy} onChange={e => p.onFilter(e.target.value as EvidenceFilter)}>
          {FILTER_OPTIONS.map(([value, label]) => <option key={value} value={value}>{value === "ready" && !p.adviceOn ? "Facts complete" : label}</option>)}
        </SelectField>
      </label> : null}
    </div>
    <p role="status" aria-atomic="true" className="mt-sm text-control text-ink-soft">{status}</p>
    {p.search ? <ReadAs search={p.search} /> : null}
    <div className="mt-md space-y-md">{p.visible.map(c => <WineCard key={c.packageId} c={c} match={matches.get(c.packageId)} {...p} />)}</div>
    {!p.stock.length ? <p className="mt-sm">No wines are in stock here right now.</p>
      : p.hidden ? <p className="mt-sm">{plural(p.hidden, "wine in stock matches", "wines in stock match")} this search, but the wine facts filter hides {p.hidden === 1 ? "it" : "them"}. Choose “All wines” in the filter to see {p.hidden === 1 ? "it" : "them"}.</p>
      : !p.visible.length && !p.nearest.length ? <p className="mt-sm">No wines match this search{p.canFilter ? " and filter" : ""}.{p.adviceOn ? " Your chosen wines are unchanged." : ""}</p> : null}
    {p.nearest.length ? <section aria-labelledby="discovery-nearest-heading" className="mt-md">
      <h3 id="discovery-nearest-heading" className="font-serif text-subheading">Nearest wines, not {listWords(missing, "or")}</h3>
      <p className="mt-xs text-control text-ink-soft">These fit the rest of the search. Check the vintage and size of each one.</p>
      <div className="mt-sm space-y-md">{p.nearest.map(c => <WineCard key={c.packageId} c={c} match={matches.get(c.packageId)} {...p} />)}</div>
    </section> : null}
    {p.search ? <SearchLimits search={p.search} stock={p.stock} /> : null}
    {p.stock.length ? <p className="mt-md text-control text-ink-soft">Wine facts are what your team recorded from a label, tasting or producer document, with the date they noted it.{p.search ? "" : " Wines are listed A to Z until you search."}</p> : null}
  </section>;
}

function WineCard({ c, match, ...p }: Props & { c: AdviceCandidate; match: WineMatch | undefined }) {
  const status = evidenceStatus(c, p.task);
  const included = p.selectionIds.includes(c.packageId);
  const vintage = c.vintageYear !== null ? null : c.vintageKind === "non_vintage" ? "NV" : "Vintage unknown";
  const checkedAt = p.availability?.packageId === c.packageId ? venueTimeInSentence(p.availability.checkedAt) : null;
  return <article className="break-words rounded-card border border-rule bg-surface p-md shadow-card">
    <div>
        <h3 className={styles.wineTitle}>{c.wineName}</h3>
        <p className="mt-xs text-control text-ink-soft">{c.producerName}</p>
        <p className="mt-xs text-control">{vintage === null ? <span className={styles.mono}>{c.vintageYear}</span> : vintage} · <span className={styles.mono}>{c.volumeMl}</span> ml{c.packageKind ? ` ${packageWord(c.packageKind, 1)}` : ""}</p>
    </div>
    {match ? <WhyMatch match={match} /> : null}
    <div className={styles.facts}>
      <p><strong>{c.sealedPackages}</strong><span>sealed {packageWord(c.packageKind, c.sealedPackages)}</span></p>
      <p><strong>{c.openBottles}</strong><span>open {packageWord(c.packageKind, c.openBottles)} with wine</span></p>
    </div>
    {p.adviceOn && <>
      <label className="mt-sm flex min-h-11 items-center gap-sm text-control">
        <input type="checkbox" aria-label={`Ask about ${wineLabel(c)}`} aria-disabled={!included && (p.selectionIds.length >= SHORTLIST_LIMIT || hasTooManyFacts(c))} className="size-5 shrink-0" checked={included} disabled={p.busy || p.blocked} onChange={() => p.onToggle(c)} />
        <span>Ask about this wine</span>
      </label>
      <p className={`mt-xs text-control ${status !== "ready" ? styles.riskNote : ""}`}>Wine facts: {evidenceWords(status)}{status !== "ready" ? ". Advice can't rank this wine for this request." : ""}</p>
    </>}
    {match?.reasons.length ? <details className="mt-sm text-control"><summary>All recorded facts</summary><RecordedFacts wine={c} /></details> : <RecordedFacts wine={c} />}
    {!c.evidence.length && <p className="mt-xs text-control text-ink-soft">No wine facts recorded yet.</p>}
    <div className="mt-md flex flex-wrap items-start gap-sm">
      <PressButton disabled={p.busy || p.blocked} onClick={() => p.onCheck(c)}>Check stock again</PressButton>
      {p.availability?.packageId === c.packageId && <div className="basis-full space-y-sm">
        <p className="text-control">In stock {checkedAt ? `as of ${checkedAt}` : "when checked"}. {p.destination === "service" ? "Service" : "The collection"} checks again before anything changes.</p>
        <PressButton disabled={p.busy || p.blocked} onClick={() => p.onContinue(c)}>Continue to {p.destination}</PressButton>
      </div>}
      {p.canChooseForFacts && <PressButton disabled={p.busy || p.blocked} onClick={() => p.onChooseForFacts(c)}>Record facts for this wine</PressButton>}
    </div>
  </article>;
}

function RecordedFacts({ wine }: { wine: AdviceCandidate }) {
  return wine.evidence.map(e => <div key={e.assertionId} className="mt-xs break-words text-control text-grey">
    <p>{sourceKindLabel(e.sourceKind)} · {e.sourceRef} · noted {venueTimeInSentence(e.observedAt) ?? "on an unknown date"}</p>
    <p>{factsLine(e.facts)}</p>
  </div>);
}
