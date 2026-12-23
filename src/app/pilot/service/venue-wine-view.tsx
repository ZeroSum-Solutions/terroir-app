"use client";

import { useId, useMemo, useState } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { SelectField } from "@/components/terroir-ui/select-field";
import { summarizeAvailability, type AvailabilityRow } from "@/domains/custody/availability";
import { unconfirmedLots } from "@/domains/custody/batch-move";
import { sameScope } from "@/domains/custody/contract";
import type { StockWorkspace } from "@/domains/custody/stock-read";
import type { VenuePlacesWorkspace } from "@/domains/custody/venue-place-contract";
import { filterVenueWines, sortVenueWines, summarizeVenueWines, venuePlaces, venueWineTotals, vintageText,
  type VenuePlaceOption, type VenueWine, type VenueWineOrder } from "@/domains/custody/venue-wines";
import { BatchMove, type BatchMoveControls } from "./batch-move/batch-move-form";
import { BatchStatus } from "./batch-move/batch-status";
import { namePlaces } from "./batch-move/place-names";
import { NotSetUp, VenueWineDetail } from "./venue-wine-detail";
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

/** Read-only, unless `batch` is given: then sealed bottles of one wine can be moved together from its detail. */
export function VenueWineView({ data, batch }: { data: StockWorkspace; batch?: BatchMoveControls }) {
  const [query, setQuery] = useState("");
  const [placeId, setPlaceId] = useState("");
  // Stock names only the places that hold some; bottles can also go to an empty one.
  const [lastRead, setRead] = useState<VenuePlacesWorkspace | null>(null);
  const read = lastRead?.actorUserId === data.actorUserId && sameScope(lastRead.scope, data.scope) ? lastRead : null;
  const [order, setOrder] = useState<VenueWineOrder>("name");
  // Typing in the filter re-runs only the filter and sort, not the stock roll-up.
  const rows = useMemo(() => readRows(data), [data]);
  const summary = useMemo(() => rows && summarize(rows, placeId), [rows, placeId]);
  const view = useMemo(() => summary && { ...summary, shown: sortVenueWines(filterVenueWines(summary.inPlace, query), order) }, [summary, query, order]);
  const placeName = (id: string) => read?.places.some((place) => place.placeId === id) ? namePlaces(read.places)(id)
    : view?.places.find((place) => place.id === id)?.text ?? "the new place";
  const clear = () => { setQuery(""); setPlaceId(""); setOrder("name"); };
  return <section aria-labelledby="venue-wines-heading" className="@container rounded-card border border-rule bg-surface shadow-card p-md">
    <h3 id="venue-wines-heading" className="font-serif text-subheading">Every wine here</h3>
    {batch ? <><BatchStatus action="move" command={batch.move} placeName={placeName} />
      <BatchStatus action="setup" command={batch.setup} /></> : null}
    {!view ? <p role="status" className="mt-sm text-control text-risk-ink">Wines can’t be listed: stock changed while it was loading. Refresh stock.</p>
      : <VenueWineList data={data} batch={batch} onPlaces={setRead} view={view} query={query} order={order} setQuery={setQuery} setPlaceId={setPlaceId} setOrder={setOrder} clear={clear} />}
  </section>;
}

function VenueWineList({ data, batch, onPlaces, view, query, order, setQuery, setPlaceId, setOrder, clear }: {
  data: StockWorkspace; batch?: BatchMoveControls; onPlaces: (places: VenuePlacesWorkspace) => void; view: View; query: string; order: VenueWineOrder; clear: () => void;
  setQuery: (value: string) => void; setPlaceId: (value: string) => void; setOrder: (value: VenueWineOrder) => void;
}) {
  const totals = venueWineTotals(view.shown);
  const placeText = new Map(view.places.map((place) => [place.id, place.text]));
  const empty = view.all.length === 0;
  const prefix = useId();
  // One wine detail at a time. A wine that a filter hides closes its detail instead of reopening later.
  const [selected, setSelected] = useState<string | null>(null);
  const selectedShown = selected !== null && view.shown.some((wine) => wine.packageId === selected);
  if (selected !== null && !selectedShown) setSelected(null);
  const toggleId = (packageId: string) => `${prefix}-toggle-${packageId}`;
  const close = (packageId: string) => { setSelected(null); document.getElementById(toggleId(packageId))?.focus(); };
  const wineDesc = (wine: VenueWine) => `${wine.identity.producerName} ${wine.identity.wineName} ${vintageText(wine.identity)} ${wine.identity.volumeMl} ml`;
  const descCounts = new Map<string, number>();
  for (const wine of view.shown) { const desc = wineDesc(wine); descCounts.set(desc, (descCounts.get(desc) ?? 0) + 1); }
  // Bottles in an unanswered set-up may be set up already, so they aren't counted as "not set up yet".
  const unsure = unconfirmedLots(data, batch?.setup.pending ?? null).filter((lot) => !view.activePlace || lot.custodyLocationId === view.activePlace);
  const unsureOf = (packageId: string) => unsure.reduce((sum, lot) => sum + (lot.identity.packageId === packageId ? lot.packageCount : 0), 0);
  const wineRef = refsFor(view.shown.map((wine) => wine.packageId));
  const buttonLabel = (wine: VenueWine) => {
    const desc = wineDesc(wine);
    return (descCounts.get(desc) ?? 0) > 1 ? `${desc} (${wineRef(wine.packageId)})` : desc;
  };
  return <>
    {empty ? null : <>
      <p aria-label="Totals for the wines shown" className="mt-xs text-control text-grey">{totals.wines} {totals.wines === 1 ? "wine" : "wines"} · Sealed bottles {known(totals.sealedPackages)} · Open bottles {totals.openBottles} with {totals.remainingOpenMl} ml left</p>
      <div className="mt-md grid gap-sm sm:grid-cols-3">
        <label className="block text-control font-medium">Filter wines<input type="search" placeholder="Producer, wine, vintage, size or place" maxLength={200} className={`${INPUT} mt-xs`} value={query} onChange={(event) => setQuery(event.target.value)} /></label>
        <label className="block text-control font-medium">Place<SelectField className={`${INPUT} mt-xs`} value={view.activePlace} onChange={(event) => setPlaceId(event.target.value)}>
          <option value="">All places</option>{view.places.map((place) => <option key={place.id} value={place.id}>{place.text}</option>)}</SelectField></label>
        <label className="block text-control font-medium">Sort by<SelectField className={`${INPUT} mt-xs`} value={order} onChange={(event) => { if (isOrder(event.target.value)) setOrder(event.target.value); }}>
          {ORDERS.map(([value, text]) => <option key={value} value={value}>{text}</option>)}</SelectField></label>
      </div>
    </>}
    <p role="status" aria-label="Wine view results" className="mt-md text-control text-ink-soft">{empty ? "No stock recorded here yet."
      : view.shown.length === 0 ? "No wine matches these filters." : `Showing ${view.shown.length} of ${view.inPlace.length} ${view.inPlace.length === 1 ? "wine" : "wines"}`}</p>
    {!empty && view.shown.length === 0 ? <PressButton className="mt-sm" onClick={clear}>Clear filters</PressButton> : null}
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
              <div><dt className={LABEL}>Not set up yet</dt><dd><NotSetUp count={wine.unpreparedPackages} unsure={unsureOf(wine.packageId)} /></dd></div>
            </>}
            <div><dt className={LABEL}>Open bottles</dt><dd><span className="font-mono">{wine.openBottles}</span> · {wine.remainingOpenMl} ml left</dd></div>
            <div className="col-span-2 min-w-0 @4xl:col-span-1"><dt className={LABEL}>Places</dt><dd className="break-words text-mark">{wine.places.map((place) => placeText.get(place.custodyLocationId) ?? place.label).join(", ")}</dd></div>
          </dl>
          <PressButton id={toggleId(wine.packageId)} className="mt-sm @4xl:col-span-2 @4xl:justify-self-start" aria-expanded={selected === wine.packageId}
            aria-controls={selected === wine.packageId ? `${prefix}-detail-${wine.packageId}` : undefined}
            onClick={() => setSelected((current) => current === wine.packageId ? null : wine.packageId)}>
            {selected === wine.packageId ? "Hide places" : "Show places"}<span className="sr-only"> for {buttonLabel(wine)}</span>
          </PressButton>
          {batch && selected === wine.packageId && wine.sealedPackages !== 0 ? <BatchMove {...batch} onPlaces={onPlaces} data={data} rows={view.rows} packageId={wine.packageId}
            placeId={view.activePlace} wineName={buttonLabel(wine)} /> : null}
          {selected === wine.packageId ? <VenueWineDetail data={data} rows={view.rows} packageId={wine.packageId} placeId={view.activePlace}
            unsure={unsure} panelId={`${prefix}-detail-${wine.packageId}`} placeText={placeText} onClose={() => close(wine.packageId)} /> : null}
        </li>)}
      </ul>
    </> : null}
  </>;
}
