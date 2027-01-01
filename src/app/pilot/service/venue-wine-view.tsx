"use client";

import { X } from "lucide-react";
import { useId, useMemo, useRef, useState } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { SelectField } from "@/components/terroir-ui/select-field";
import { summarizeAvailability, type AvailabilityRow } from "@/domains/custody/availability";
import type { StockWorkspace } from "@/domains/custody/stock-read";
import { filterVenueWines, sortVenueWines, summarizeVenueWines, venuePlaces, venueWineTotals, vintageText,
  type VenuePlaceOption, type VenueWine, type VenueWineOrder } from "@/domains/custody/venue-wines";
import { VenueWineDetail } from "./venue-wine-detail";
import { buildStockEvidence, countStockStates, filterByStockState, VenueWineStateChips,
  type VenueWineStockCounts, type VenueWineStockFilter } from "./venue-wine-filters";
import { refsFor } from "./service-words";

// Same input classes as the service search and action controls.
const INPUT = "min-h-12 w-full rounded-[14px] border border-edge bg-surface px-sm text-base text-ink focus-ring disabled:bg-surface-sunken disabled:text-ink-disabled disabled:cursor-not-allowed aria-invalid:border-risk-ink";
// Columns follow the width of this section, not the viewport: five columns need about 56rem to fit their headings.
const ROW = "@4xl:grid @4xl:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] @4xl:items-start @4xl:gap-sm";
const COLUMNS = "grid grid-cols-2 gap-sm @4xl:grid-cols-5";
const LABEL = "text-ink-soft @4xl:sr-only";
const ORDERS: [VenueWineOrder, string][] = [["name", "Name"], ["quantity", "Quantity on hand"], ["vintage", "Vintage, newest first"]];
const isOrder = (value: string): value is VenueWineOrder => ORDERS.some(([order]) => order === value);
const known = (value: number | null) => value ?? "Unknown";

type View = { rows: AvailabilityRow[]; all: VenueWine[]; inPlace: VenueWine[]; shown: VenueWine[]; places: VenuePlaceOption[]; activePlace: string };
type Summary = Omit<View, "shown">;
// Records that do not agree never become quantities.
function readRows(data: StockWorkspace): AvailabilityRow[] | undefined {
  try { return summarizeAvailability(data); } catch { return undefined; }
}
function summarize(rows: AvailabilityRow[], placeId: string): Summary | undefined {
  try {
    const places = venuePlaces(rows);
    const activePlace = places.some((place) => place.id === placeId) ? placeId : "";
    const all = summarizeVenueWines(rows);
    return { rows, all, inPlace: activePlace ? summarizeVenueWines(rows, activePlace) : all, places, activePlace };
  } catch { return undefined; }
}

export function VenueWineView({ data }: { data: StockWorkspace }) {
  const [query, setQuery] = useState("");
  const [placeId, setPlaceId] = useState("");
  const [stockFilter, setStockFilter] = useState<VenueWineStockFilter>("all");
  const [order, setOrder] = useState<VenueWineOrder>("name");
  // Typing in the filter re-runs only the filter and sort, not the stock roll-up.
  const rows = useMemo(() => readRows(data), [data]);
  const summary = useMemo(() => rows && summarize(rows, placeId), [rows, placeId]);
  const matchedByQuery = useMemo(() => summary && filterVenueWines(summary.inPlace, query), [summary, query]);
  const stockEvidence = useMemo(() => summary && buildStockEvidence(summary.rows, summary.activePlace), [summary]);
  const stockCounts = useMemo(
    () => matchedByQuery && stockEvidence && countStockStates(matchedByQuery, stockEvidence),
    [matchedByQuery, stockEvidence],
  );
  const view = useMemo(
    () => summary && matchedByQuery && stockEvidence
      && { ...summary, shown: sortVenueWines(filterByStockState(matchedByQuery, stockFilter, stockEvidence), order) },
    [summary, matchedByQuery, stockEvidence, stockFilter, order],
  );
  const clear = () => { setQuery(""); setPlaceId(""); setStockFilter("all"); setOrder("name"); };
  return <section aria-labelledby="venue-wines-heading" className="@container rounded-card border border-rule bg-surface shadow-card p-md">
    <h3 id="venue-wines-heading" className="font-serif text-subheading">Every wine here</h3>
    {!view || !stockCounts ? <p role="status" className="mt-sm text-control text-risk-ink">Wines can’t be listed: stock changed while it was loading. Refresh stock.</p>
      : <VenueWineList data={data} view={view} stockCounts={stockCounts} query={query} stockFilter={stockFilter} order={order}
        setQuery={setQuery} setPlaceId={setPlaceId} setStockFilter={setStockFilter} setOrder={setOrder} clear={clear} />}
  </section>;
}

const wineDesc = (wine: VenueWine) => `${wine.identity.producerName} ${wine.identity.wineName} ${vintageText(wine.identity)} ${wine.identity.volumeMl} ml`;

function VenueWineList({ data, view, stockCounts, query, stockFilter, order, setQuery, setPlaceId, setStockFilter, setOrder, clear }: {
  data: StockWorkspace; view: View; stockCounts: VenueWineStockCounts; query: string; stockFilter: VenueWineStockFilter; order: VenueWineOrder;
  clear: () => void; setQuery: (value: string) => void; setPlaceId: (value: string) => void;
  setStockFilter: (value: VenueWineStockFilter) => void; setOrder: (value: VenueWineOrder) => void;
}) {
  const totals = useMemo(() => venueWineTotals(view.shown), [view.shown]);
  const placeText = useMemo(() => new Map(view.places.map((place) => [place.id, place.text])), [view.places]);
  const empty = view.all.length === 0;
  const prefix = useId();
  const searchRef = useRef<HTMLInputElement>(null);
  // One wine detail at a time. A wine that a filter hides closes its detail instead of reopening later.
  const [selected, setSelected] = useState<string | null>(null);
  const selectedShown = selected !== null && view.shown.some((wine) => wine.packageId === selected);
  if (selected !== null && !selectedShown) setSelected(null);
  const toggleId = (packageId: string) => `${prefix}-toggle-${packageId}`;
  const close = (packageId: string) => { setSelected(null); document.getElementById(toggleId(packageId))?.focus(); };
  const buttonLabels = useMemo(() => {
    const descCounts = new Map<string, number>();
    for (const wine of view.shown) { const desc = wineDesc(wine); descCounts.set(desc, (descCounts.get(desc) ?? 0) + 1); }
    const wineRef = refsFor(view.shown.map((wine) => wine.packageId));
    return new Map(view.shown.map((wine) => {
      const desc = wineDesc(wine);
      return [wine.packageId, (descCounts.get(desc) ?? 0) > 1 ? `${desc} (${wineRef(wine.packageId)})` : desc];
    }));
  }, [view.shown]);
  const hasActiveFilters = query !== "" || view.activePlace !== "" || stockFilter !== "all" || order !== "name";
  const clearQuery = () => { setQuery(""); searchRef.current?.focus(); };
  const clearAll = () => { clear(); searchRef.current?.focus(); };
  return <>
    {empty ? null : <>
      <p aria-label="Totals for the wines shown" className="mt-xs text-control text-grey">{totals.wines} {totals.wines === 1 ? "wine" : "wines"} · Sealed bottles {known(totals.sealedPackages)} · Open bottles {totals.openBottles} with {totals.remainingOpenMl} ml left</p>
      <div className="mt-md grid gap-sm sm:grid-cols-3">
        <div className="relative">
          <label className="block text-control font-medium">Filter wines
            <input ref={searchRef} type="search" placeholder="Producer, wine, vintage, size or place" maxLength={200}
              className={`${INPUT} mt-xs [&::-webkit-search-cancel-button]:appearance-none ${query ? "pr-12" : ""}`}
              value={query} onChange={(event) => setQuery(event.target.value)} />
          </label>
          {query ? (
            <button type="button" aria-label="Clear search" onClick={clearQuery}
              className="absolute right-0.5 bottom-0.5 grid size-11 place-items-center rounded-pill text-ink-soft hover:text-ink focus-ring">
              <X size={20} strokeWidth={2} aria-hidden="true" />
            </button>
          ) : null}
        </div>
        <label className="block text-control font-medium">Place<SelectField className={`${INPUT} mt-xs`} value={view.activePlace} onChange={(event) => setPlaceId(event.target.value)}>
          <option value="">All places</option>{view.places.map((place) => <option key={place.id} value={place.id}>{place.text}</option>)}</SelectField></label>
        <label className="block text-control font-medium">Sort by<SelectField className={`${INPUT} mt-xs`} value={order} onChange={(event) => { if (isOrder(event.target.value)) setOrder(event.target.value); }}>
          {ORDERS.map(([value, text]) => <option key={value} value={value}>{text}</option>)}</SelectField></label>
      </div>
      <VenueWineStateChips value={stockFilter} counts={stockCounts} onChange={setStockFilter} />
    </>}
    <div className="mt-md flex flex-wrap items-center justify-between gap-sm">
      <p role="status" aria-label="Wine view results" className="text-control text-ink-soft">{empty ? "No stock recorded here yet."
        : view.shown.length === 0 ? "No wine matches these filters." : `Showing ${view.shown.length} of ${view.inPlace.length} ${view.inPlace.length === 1 ? "wine" : "wines"}`}</p>
      {!empty && hasActiveFilters ? <PressButton onClick={clearAll}>Clear filters</PressButton> : null}
    </div>
    {view.shown.length > 0 ? <>
      <div aria-hidden="true" className={`mt-md hidden border-b border-rule pb-xs text-caption font-semibold uppercase text-ink-soft ${ROW}`}>
        <span>Wine</span><span className={COLUMNS}><span>On hand</span><span>Sealed bottles</span><span>Not set up yet</span><span>Open bottles</span><span>Places</span></span>
      </div>
      <ul aria-label="Wines by bottle format" className="mt-sm grid gap-sm @4xl:mt-0 @4xl:gap-0">
        {view.shown.map((wine) => <li key={wine.packageId} data-package-id={wine.packageId} className={`min-w-0 rounded-card border border-rule p-sm @4xl:rounded-none @4xl:border-0 @4xl:border-b @4xl:px-0 @4xl:py-sm ${ROW}`}>
          <div className="min-w-0">
            <p className="break-words text-control text-ink-soft">{wine.identity.producerName}</p>
            <h4 className="break-words font-serif text-body-lg">{wine.identity.wineName}</h4>
            <p className="break-words text-control">{vintageText(wine.identity)} · {wine.identity.volumeMl} ml</p>
          </div>
          <dl className={`mt-sm text-control @4xl:mt-0 ${COLUMNS}`}>
            <div><dt className={LABEL}>On hand</dt><dd className="font-mono">{known(wine.onHand)}</dd></div>
            {wine.conflicting ? <div className="col-span-2"><dt className="sr-only">Sealed bottles</dt><dd className="text-risk-ink">Stock changed while loading. Refresh stock.</dd></div> : <>
              <div><dt className={LABEL}>Sealed bottles</dt><dd className="font-mono">{known(wine.sealedPackages)}</dd></div>
              <div><dt className={LABEL}>Not set up yet</dt><dd className="font-mono">{known(wine.unpreparedPackages)}</dd></div>
            </>}
            <div><dt className={LABEL}>Open bottles</dt><dd><span className="font-mono">{wine.openBottles}</span> · {wine.remainingOpenMl} ml left</dd></div>
            <div className="col-span-2 min-w-0 @4xl:col-span-1"><dt className={LABEL}>Places</dt><dd className="break-words text-mark">{wine.places.map((place) => placeText.get(place.custodyLocationId) ?? place.label).join(", ")}</dd></div>
          </dl>
          <PressButton id={toggleId(wine.packageId)} className="mt-sm @4xl:col-span-2 @4xl:justify-self-start" aria-expanded={selected === wine.packageId}
            aria-controls={selected === wine.packageId ? `${prefix}-detail-${wine.packageId}` : undefined}
            onClick={() => setSelected((current) => current === wine.packageId ? null : wine.packageId)}>
            {selected === wine.packageId ? "Hide places" : "Show places"}<span className="sr-only"> for {buttonLabels.get(wine.packageId) ?? wineDesc(wine)}</span>
          </PressButton>
          {selected === wine.packageId ? <VenueWineDetail data={data} rows={view.rows} packageId={wine.packageId} placeId={view.activePlace}
            panelId={`${prefix}-detail-${wine.packageId}`} placeText={placeText} onClose={() => close(wine.packageId)} /> : null}
        </li>)}
      </ul>
    </> : null}
  </>;
}
