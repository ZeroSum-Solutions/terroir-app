"use client";

import Link from "next/link";
import { useEffect, useEffectEvent, useMemo, useState } from "react";
import type { AvailabilityReadState } from "@/domains/custody/availability";
import type { StockWorkspace } from "@/domains/custody/stock-read";
import { onProposalChanged } from "@/lib/pilot/assistant-events";
import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import { scopeQuery, type VenueSelection } from "../service/physical-client-api";
import { useStockFreshness } from "../service/stock-freshness";
import { StockWorkspaceLoader } from "../service/stock-workspace";
import { useVenueAbility, VenueAccessProvider } from "../service/venue-access";
import { useWorkspaceHidden } from "../service/workspace-access";
import { SHELF } from "./bottle";
import { CellarHero, HeroFigures } from "./cellar-hero";
import { liveCellar, wineAmount, wineTitle } from "./live-model";
import { bottles } from "./model";
import { action, RedButton, RedSheet } from "./parts";
import { RackTiles } from "./rack-tiles";
import "./red-field.css";

/** Stock does not record a wine's colour, so the bottles stand in for the cellar as a whole and name no wine. */
const TILE_PHOTOS = [[SHELF[2], SHELF[0]], [], [SHELF[4]], [SHELF[3]]];

function CellarLink({ href, tone, children }: { href: string; tone: "ink" | "field"; children: string }) {
  return <Link href={href} className={action(tone, "flex-1")} onClick={(event) => {
    // A click that opens a new tab leaves nothing behind.
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    if (!requestWorkspaceNavigation(href)) event.preventDefault();
  }}>{children}</Link>;
}

function LiveCellarView({ data, refresh, readState }: { data: StockWorkspace; refresh: () => void; readState: AvailabilityReadState }) {
  const view = useMemo(() => liveCellar(data), [data]);
  const [placeId, setPlaceId] = useState<string | null>(null);
  // An open rack would lie over the way back in while access is checked again.
  if (useWorkspaceHidden() && placeId) setPlaceId(null);
  const { now, freshness } = useStockFreshness(data.observation, readState);
  const old = now > 0 && freshness === "stale";
  const { tenantId, venueId } = data.scope;
  // Ask can change stock from its own sheet while this screen is open.
  const changed = useEffectEvent((scope: { businessId: string; venueId: string }) => { if (scope.businessId === tenantId && scope.venueId === venueId) refresh(); });
  useEffect(() => onProposalChanged((scope) => changed(scope)), []);
  const service = useVenueAbility(tenantId, venueId, "service").state, count = useVenueAbility(tenantId, venueId, "count").state;
  const query = scopeQuery({ businessId: tenantId, venueId });
  // When the check itself fails the links stay: each screen checks again and explains.
  const offered = (state: typeof service) => state === "allowed" || state === "unavailable";
  const refreshing = readState === "refreshing";
  // A second tap would only abort the read under way and start it again.
  const again = <RedButton tone="field" className="mt-3 w-full disabled:opacity-60" onClick={refresh} disabled={refreshing} aria-busy={refreshing}>Refresh stock</RedButton>;

  if (!view) return <section className="px-5 py-10 lg:px-10 lg:py-24">
    <h1 className="rf-display text-5xl font-extrabold leading-[0.95] tracking-tight lg:text-7xl">Stock changed</h1>
    <p role="status" className="mb-4 mt-4 max-w-[34ch] text-lg text-(--rf-soft)">It moved while this was loading, so there is no count to trust yet.</p>
    <RedButton onClick={refresh}>Refresh stock</RedButton>
  </section>;
  const place = view.places.find((item) => item.id === placeId);
  // A failed refresh, or stock with no server time to judge it by, is as much a reason to refresh as old figures.
  const aged = old || readState === "stale";
  const needsRefresh = view.unsettled || aged || freshness === "unavailable";
  return <>
    <CellarHero total={view.sealed} label={`Sealed at ${data.context.venueName}`} decor={SHELF}
      card={<>
        <HeroFigures label="Open now" value={bottles(view.open)} note={`${view.openMl.toLocaleString("en-US")} ml`} noteLabel="left to pour" />
        {view.unsettled ? <p role="status" className="mt-3 px-1 text-sm font-semibold">Some stock changed while this was loading.</p> : null}
        {old && readState === "current" && !view.unsettled ? <p role="status" className="mt-3 px-1 text-sm font-semibold">This may be out of date.</p> : null}
        {freshness === "unavailable" && !view.unsettled && !aged ? <p role="status" className="mt-3 px-1 text-sm font-semibold">Stock time unknown.</p> : null}
        {needsRefresh ? again : null}
        {offered(service) || offered(count) ? <div className="mt-4 flex gap-2">
          {offered(service) ? <CellarLink href={`/pilot/service${query}`} tone="ink">Serve wine</CellarLink> : null}
          {offered(count) ? <CellarLink href={`/pilot/count${query}`} tone="field">Count stock</CellarLink> : null}
        </div> : null}
      </>} />
    <section className="px-4 pb-10 pt-12 lg:px-10 lg:pt-24">
      <h2 className="rf-display px-1 text-5xl font-extrabold leading-[0.95] tracking-tight lg:text-7xl">Your racks</h2>
      {view.places.length === 0 ? <p className="mt-5 px-1 text-lg text-(--rf-soft)">Nothing is in stock at this venue yet. Receive a delivery to fill the first rack.</p>
        : <RackTiles onOpen={setPlaceId} tiles={view.places.map((item, index) => ({ id: item.id, label: item.label, count: item.count, photos: TILE_PHOTOS[index % 4] }))} />}
    </section>
    {place ? <RedSheet title={place.count === null ? place.label : `${place.label}, ${place.count.toLocaleString("en-US")} sealed`} close={() => setPlaceId(null)}>
      {place.unsettled ? <p className="mt-2 text-base font-semibold">Stock here changed while it was loading. Refresh before you rely on it.</p>
        : place.count === null ? <p className="mt-2 text-base">Some sealed bottles here have not been counted.</p> : null}
      {refreshing ? <p role="status" className="mt-2 text-base font-semibold">Refreshing…</p> : null}
      {aged && !refreshing && !view.unsettled ? <p role="status" className="mt-2 text-base font-semibold">This may be out of date.</p> : null}
      {view.unsettled && !place.unsettled ? <p role="status" className="mt-2 text-base font-semibold">Some stock changed while this was loading.</p> : null}
      {freshness === "unavailable" && !view.unsettled && !aged ? <p role="status" className="mt-2 text-base font-semibold">Stock time unknown.</p> : null}
      {needsRefresh ? again : null}
      <ul className="rf-scroll mt-4 min-h-24 divide-y divide-black/15 overflow-y-auto">
        {place.wines.map((wine) => <li key={wine.packageId} className="flex items-baseline justify-between gap-4 py-3">
          <span className="min-w-0 break-words text-lg font-semibold leading-tight">{wineTitle(wine.identity)}<span className="block text-sm font-normal text-(--rf-soft)">{wine.identity.producerName}, {wine.identity.volumeMl} ml</span></span>
          <span className="max-w-[45%] shrink-0 text-right font-semibold tabular-nums">{wineAmount(wine)}</span>
        </li>)}
      </ul>
      <RedButton className="mt-4 w-full shrink-0" onClick={() => setPlaceId(null)}>Close</RedButton>
    </RedSheet> : null}
  </>;
}

/** The venue's real stock in the Red Field look. It reads stock and changes nothing. */
export function LiveCellar({ initialScope }: { initialScope?: VenueSelection }) {
  return <div data-look="red-field" data-chrome="app" className="min-h-[60dvh] [&>p]:p-5 [&>section]:p-5 [&>div>p]:p-5">
    <VenueAccessProvider>
      <StockWorkspaceLoader initialScope={initialScope} preserveOnRefresh>{(data, refresh, readState) => <LiveCellarView data={data} refresh={refresh} readState={readState} />}</StockWorkspaceLoader>
    </VenueAccessProvider>
  </div>;
}
