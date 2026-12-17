"use client";

import { useEffect, useRef } from "react";
import { ChevronDown, Search } from "lucide-react";
import { availability } from "@/lens/core/selectors";
import { useDemoStore } from "@/lens/core/use-demo-store";
import { setWinesView, useViewState } from "@/lens/core/view-state";
import {
  filterVenueWines, sortVenueWines, summarizeVenueWines, venuePlaces,
  venueWineTotals, vintageText, type VenueWine, type VenueWineOrder,
} from "@/domains/custody/venue-wines";
import { Button, WineThumb } from "@/lens/ui/kit";
import { WineDetail } from "./wine-detail";

const controlClass = "field-well min-h-11 min-w-0 rounded-pill border px-sm focus-ring";
const orders: Record<VenueWineOrder, string> = { name: "Producer", quantity: "Quantity", vintage: "Vintage" };

function readWines(rows: ReturnType<typeof availability>, placeId: string, query: string, order: VenueWineOrder) {
  if (!rows) return null;
  try {
    const stock = summarizeVenueWines(rows, placeId || undefined);
    const wines = sortVenueWines(filterVenueWines(stock, query), order);
    return { wines, totals: venueWineTotals(wines) };
  } catch {
    return null;
  }
}

export function WinesScreen() {
  const { state } = useDemoStore();
  // View settings live in the shared view store, so the ask agent can read and change them.
  const { query, placeId: place, order, selected } = useViewState().wines;
  const setQuery = (next: string) => setWinesView({ query: next });
  const setPlace = (next: string) => setWinesView({ placeId: next });
  const setOrder = (next: VenueWineOrder) => setWinesView({ order: next });
  const setSelected = (next: string | null) => setWinesView({ selected: next });
  const search = useRef<HTMLInputElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const rows = availability(state);
  const places = rows ? venuePlaces(rows) : [];
  const placeId = places.some(({ id }) => id === place) ? place : "";
  const result = readWines(rows, placeId, query, order);

  function closeDetail() {
    setSelected(null);
    opener.current?.focus();
  }

  useEffect(()=>{
    if(!selected)return;
    function close(event:KeyboardEvent){
      if(event.key==="Escape"&&!event.defaultPrevented&&opener.current?.closest("li")?.contains(event.target as Node)){
        setWinesView({selected:null});
        opener.current.focus();
      }
    }
    document.addEventListener("keydown",close);
    return ()=>document.removeEventListener("keydown",close);
  },[selected]);

  function row(wine: VenueWine) {
    const { identity, packageId, sealedPackages, openBottles } = wine;
    const open = selected === packageId;
    const detailId = `wine-detail-${packageId}`;
    const vintage = vintageText(identity);
    return (
      <li key={packageId} className="min-w-0 border-b border-rule last:border-b-0">
        <button type="button" ref={open ? opener : undefined}
          data-testid={`wine-row-${identity.wineId}`} aria-expanded={open} aria-controls={open ? detailId : undefined}
          onClick={() => open ? closeDetail() : setSelected(packageId)}
          className="flex min-h-11 w-full items-start gap-xs rounded-md px-xs py-sm text-start focus-ring-inset hover:bg-surface-raised aria-expanded:bg-surface-raised">
          <WineThumb label={identity.wineName} wineId={identity.wineId} />
          <span className="grid min-w-0 flex-1 gap-2xs">
            <span className={`wrap-anywhere font-display text-body-lg ${open ? "text-mark" : "text-ink"}`}>{identity.wineName}</span>
            <span className="wrap-anywhere text-body-sm text-ink-soft">
              {identity.producerName} · <span className={identity.vintageYear === null ? undefined : "font-figure"}>{vintage}</span>
            </span>
            <span className="wrap-anywhere text-body-sm text-mark">{wine.places.map(({ label }) => label).join(", ")}</span>
          </span>
          <span className="grid shrink-0 gap-2xs text-end text-ledger text-ink-soft">
            <span><span className="font-figure text-ink" data-testid={`wine-sealed-${identity.wineId}`}>{sealedPackages ?? "Unknown"}</span> sealed</span>
            <span><span className="font-figure">{openBottles}</span> open</span>
          </span>
          <ChevronDown size={16} aria-hidden="true" className={open ? "shrink-0 rotate-180 text-mark" : "shrink-0 text-ink-soft"} />
        </button>
        {open ? <WineDetail id={detailId} state={state} wine={wine} placeId={placeId} onClose={closeDetail} /> : null}
      </li>
    );
  }

  return (
    <section data-testid="wines-screen" aria-labelledby="wines-heading" className="@container grid min-w-0 gap-sm">
      <h1 id="wines-heading" className="font-display text-heading-sm">Wines</h1>
      <div role="group" aria-label="Filter and sort wines" className="flex flex-wrap gap-xs">
        <label className={`focus-ring flex basis-full items-center gap-xs ${controlClass}`}>
          <Search size={16} aria-hidden="true" className="shrink-0 text-ink-soft" />
          <input ref={search} type="text" inputMode="search" aria-label="Search wines" placeholder="Search wines"
            value={query} onChange={(event) => { setQuery(event.target.value); setSelected(null); }}
            className="w-full min-w-0 self-stretch bg-transparent text-control outline-none placeholder:text-ink-soft" />
        </label>
        <select aria-label="Place" value={placeId}
          onChange={(event) => { setPlace(event.target.value); setSelected(null); }}
          className={`flex-1 text-body-sm text-mark ${controlClass}`}>
          <option value="">All places</option>
          {places.map(({ id, text }) => <option key={id} value={id}>{text}</option>)}
        </select>
        <select aria-label="Sort wines" value={order}
          onChange={(event) => setOrder(event.target.value as VenueWineOrder)}
          className={`flex-1 text-body-sm text-mark ${controlClass}`}>
          {Object.entries(orders).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </div>
      {result === null ? <p className="text-body-sm text-ink">Stock is unknown.</p> : (
        <>
          <p aria-live="polite" className="text-ledger text-ink-soft">
            <span className="font-figure">{result.totals.wines}</span> {result.totals.wines === 1 ? "wine" : "wines"} ·{" "}
            <span className="font-figure">{result.totals.sealedPackages ?? "Unknown"}</span> sealed ·{" "}
            <span className="font-figure">{result.totals.openBottles}</span> open
          </p>
          {result.wines.length > 0 ? (
            <ul className="card-surface min-w-0 rounded-card p-2xs">{result.wines.map(row)}</ul>
          ) : query.trim() ? (
            <p className="wrap-anywhere text-body-sm text-ink-soft">
              No wine matches ‘{query.trim()}’.{" "}
              <Button className="border-transparent bg-transparent px-xs text-body-sm text-mark underline"
                onClick={() => { setQuery(""); search.current?.focus(); }}>Clear the search</Button>
            </p>
          ) : <p className="text-body-sm text-ink-soft">No wines in stock.</p>}
        </>
      )}
    </section>
  );
}
