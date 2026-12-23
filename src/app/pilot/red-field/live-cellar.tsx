"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import type { StockWorkspace } from "@/domains/custody/stock-read";
import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import { scopeQuery, type VenueSelection } from "../service/physical-client-api";
import { StockWorkspaceLoader } from "../service/stock-workspace";
import { CellarHero, HeroFigures } from "./cellar-hero";
import { liveCellar, rowAmount, wineTitle } from "./live-model";
import red from "./media/red.webp";
import red2 from "./media/red2.webp";
import rose from "./media/rose.webp";
import sparkling from "./media/sparkling.webp";
import white from "./media/white.webp";
import { bottles } from "./model";
import { action, RedButton, RedSheet } from "./parts";
import { RackTiles } from "./rack-tiles";
import "./red-field.css";

/** Stock does not record a wine's colour, so these stand in for the cellar as a whole and name no wine. */
const DECOR = [red, red2, rose, white, sparkling];
const TILE_PHOTOS = [[red2, red], [], [sparkling], [rose]];

function CellarLink({ href, tone, children }: { href: string; tone: "ink" | "field"; children: string }) {
  return <Link href={href} className={action(tone)} onClick={(event) => { if (!requestWorkspaceNavigation(href)) event.preventDefault(); }}>{children}</Link>;
}

function LiveCellarView({ data }: { data: StockWorkspace }) {
  const view = useMemo(() => liveCellar(data), [data]);
  const [placeId, setPlaceId] = useState<string | null>(null);
  const place = view.places.find((item) => item.id === placeId);
  const query = scopeQuery({ businessId: data.scope.tenantId, venueId: data.scope.venueId });
  return <>
    <CellarHero total={view.sealed} label={`Sealed bottles at ${data.context.venueName}`} decor={DECOR} className="h-[calc(100dvh-65px)] lg:h-dvh [&>h1]:top-6 lg:[&>h1]:top-10"
      card={<>
        <HeroFigures label="Open now" value={bottles(view.open)} note={`${view.openMl.toLocaleString("en-US")} ml`} noteLabel="left to pour" />
        {view.unsettled ? <p role="status" className="mt-3 px-1 text-sm font-semibold">Stock changed while this was loading. Refresh before you rely on these numbers.</p> : null}
        <div className="mt-4 grid grid-cols-2 gap-2"><CellarLink href={`/pilot/service${query}`} tone="ink">Serve wine</CellarLink><CellarLink href={`/pilot/count${query}`} tone="field">Count stock</CellarLink></div>
      </>} />
    <section className="px-4 pb-10 pt-12 lg:px-10 lg:pt-24">
      <h2 className="rf-display px-1 text-5xl font-extrabold leading-[0.95] tracking-tight lg:text-7xl">Your racks</h2>
      {view.places.length === 0 ? <p className="mt-5 px-1 text-lg text-(--rf-soft)">Nothing is in stock at this venue yet. Receive a delivery to fill the first rack.</p>
        : <RackTiles onOpen={setPlaceId} tiles={view.places.map((item, index) => ({ id: item.id, label: item.label, count: item.count, photos: TILE_PHOTOS[index % 4] }))} />}
    </section>
    {place ? <RedSheet title={`${place.label}, ${bottles(place.count)}`} close={() => setPlaceId(null)}>
      {place.unsettled ? <p className="mt-2 text-base font-semibold">Stock here changed while it was loading, so these counts may be off.</p> : null}
      <ul className="rf-scroll mt-4 min-h-0 divide-y divide-black/15 overflow-y-auto">
        {place.rows.map((row) => <li key={row.key} className="flex items-baseline justify-between gap-4 py-3">
          <span className="min-w-0 break-words text-lg font-semibold leading-tight">{wineTitle(row.identity)}<span className="block text-sm font-normal text-(--rf-soft)">{row.identity.producerName}</span></span>
          <span className="shrink-0 font-semibold tabular-nums">{rowAmount(row)}</span>
        </li>)}
      </ul>
      <RedButton className="mt-4 w-full shrink-0" onClick={() => setPlaceId(null)}>Close</RedButton>
    </RedSheet> : null}
  </>;
}

/** The venue's real stock in the Red Field look. It reads stock and changes nothing. */
export function LiveCellar({ initialScope }: { initialScope?: VenueSelection }) {
  return <div data-look="red-field" data-chrome="app" className="min-h-[60dvh] [&>p]:p-5 [&>section]:p-5">
    <StockWorkspaceLoader initialScope={initialScope} preserveOnRefresh>{(data) => <LiveCellarView data={data} />}</StockWorkspaceLoader>
  </div>;
}
