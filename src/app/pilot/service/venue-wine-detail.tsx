"use client";

import { useMemo, useState } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import type { AvailabilityRow } from "@/domains/custody/availability";
import type { StockLot, StockWorkspace } from "@/domains/custody/stock-read";
import { buildVenueWineDetail, type VenueWineDetailBottle, type VenueWineDetailPlace } from "@/domains/custody/venue-wine-detail";
import { vintageText } from "@/domains/custody/venue-wines";
import { BottleGauge } from "./bottle-gauge";
import { BottleHistory } from "./bottle-history";
import { refsFor } from "./service-words";

const known = (value: number | null) => value ?? "Unknown";
const CONFLICT = "Stock changed while loading. Refresh stock.";

/** `unsure` of them are in a set-up request without an answer, so they may be set up already and aren't counted as "not set up". */
export function NotSetUp({ count, unsure }: { count: number | null; unsure: number }) {
  return count === null ? <span className="font-mono">Unknown</span>
    : <>{unsure && count <= unsure ? null : <span className="font-mono">{Math.max(count - unsure, 0)}</span>}{unsure ? `${count > unsure ? " · " : ""}${unsure} waiting for an answer` : ""}</>;
}

type Props = {
  unsure?: readonly StockLot[]; data: StockWorkspace; rows: AvailabilityRow[]; packageId: string; placeId: string;
  panelId: string; placeText: Map<string, string>; onClose: () => void;
};

/** Read-only breakdown of one wine and format by place. Fetches nothing until one physical bottle's history is chosen. */
export function VenueWineDetail({ unsure = [], data, rows, packageId, placeId, panelId, placeText, onClose }: Props) {
  const detail = useMemo(() => buildVenueWineDetail(rows, data.bottles, packageId, placeId), [rows, data.bottles, packageId, placeId]);
  const [bottleId, setBottleId] = useState<string | null>(null);
  const bottleShown = bottleId !== null && !!detail?.places.some((place) => place.bottles.some((item) => item.bottleId === bottleId));
  // A bottle that leaves this read closes its history instead of reopening later.
  if (bottleId !== null && !bottleShown) setBottleId(null);
  const bottleRef = useMemo(() => refsFor(data.bottles.map((row) => row.bottle.bottleId)), [data.bottles]);
  if (!detail) return null;
  const { identity } = detail;
  const headingId = `${panelId}-heading`;
  return <section id={panelId} aria-labelledby={headingId} className="mt-sm min-w-0 rounded-card border border-rule bg-surface-raised p-sm @4xl:col-span-2">
    <div className="flex flex-wrap items-start justify-between gap-sm">
      <div className="min-w-0 flex-1">
        <p className="text-caption font-semibold uppercase text-ink-soft">Wine detail</p>
        <p className="break-words text-control text-ink-soft">{identity.producerName}</p>
        <h5 id={headingId} className="break-words font-serif text-subheading">{identity.wineName}</h5>
        <p className="break-words text-control">{vintageText(identity)} · {identity.volumeMl} ml</p>
      </div>
      <PressButton onClick={onClose}>Close<span className="sr-only"> wine detail</span></PressButton>
    </div>
    <p className="mt-xs text-control text-grey">For looking only. Numbers are from the stock loaded on this page.</p>
    <ul aria-label="Places holding this wine" className="mt-sm grid gap-sm">
      {detail.places.map((place) => <DetailPlace key={place.custodyLocationId} place={place}
        unsure={unsure.reduce((sum, lot) => sum + (lot.identity.packageId === packageId && lot.custodyLocationId === place.custodyLocationId ? lot.packageCount : 0), 0)} panelId={panelId}
        label={placeText.get(place.custodyLocationId) ?? place.label} data={data} bottleRef={bottleRef} bottleId={bottleShown ? bottleId : null}
        toggle={(id) => setBottleId((current) => current === id ? null : id)} />)}
    </ul>
  </section>;
}

function DetailPlace({ place, unsure, label, panelId, data, bottleRef, bottleId, toggle }: {
  place: VenueWineDetailPlace; unsure: number; label: string; panelId: string; data: StockWorkspace; bottleRef: (id: string) => string;
  bottleId: string | null; toggle: (bottleId: string) => void;
}) {
  return <li data-place-id={place.custodyLocationId} className="min-w-0 rounded-card border border-rule bg-surface p-sm">
    <h6 className="break-words text-body-lg font-medium text-mark">{label}</h6>
    {place.conflicting ? <p role="status" className="mt-xs text-control text-risk-ink">{CONFLICT}</p> : <>
      <dl className="mt-xs grid grid-cols-2 gap-sm text-control">
        <div><dt className="text-ink-soft">Sealed bottles</dt><dd className="font-mono">{known(place.sealedPackages)}</dd></div>
        <div><dt className="text-ink-soft">Not set up yet</dt><dd><NotSetUp count={place.unpreparedPackages} unsure={unsure} /></dd></div>
        <div className="col-span-2"><dt className="text-ink-soft">Open bottles</dt><dd><span className="font-mono">{place.openBottles}</span> · {place.remainingOpenMl} ml left</dd></div>
      </dl>
      {place.bottles.length === 0 ? unsure > 0 ? null : <p className="mt-sm text-control text-ink-soft">No bottles set up one by one in this place.</p>
        : <ul aria-label={`Set-up bottles in ${label}`} className="mt-sm grid gap-sm">
          {place.bottles.map((item) => <DetailBottle key={item.bottleId} item={item} data={data} refText={bottleRef(item.bottleId)} historyId={`${panelId}-history-${item.bottleId}`}
            expanded={bottleId === item.bottleId} toggle={() => toggle(item.bottleId)} />)}
        </ul>}
    </>}
  </li>;
}

function DetailBottle({ item, data, refText, historyId, expanded, toggle }: {
  item: VenueWineDetailBottle; data: StockWorkspace; refText: string; historyId: string; expanded: boolean; toggle: () => void;
}) {
  return <li data-bottle-id={item.bottleId} className="min-w-0 border-t border-rule pt-sm">
    <div>
      <div className="min-w-0">
        <p className="text-control font-medium">{item.status === "open" ? "Open" : "Sealed"} · {item.remainingMl} of {item.capturedCapacityMl} ml</p>
        {item.status === "open" ? <div className="my-xs max-w-xs"><BottleGauge remainingMl={item.remainingMl} capacityMl={item.capturedCapacityMl} /></div> : null}
        <p className="font-mono text-control text-ink-soft">Bottle {refText}</p>
        <details className="text-control"><summary className="flex min-h-11 cursor-pointer items-center focus-ring">Full references<span className="sr-only"> of bottle {refText}</span></summary>
          <dl className="space-y-xs pb-sm"><div><dt className="text-ink-soft">Bottle</dt><dd className="break-all font-mono">{item.bottleId}</dd></div>
            <div><dt className="text-ink-soft">Delivery lot</dt><dd className="break-all font-mono">{item.lotId}</dd></div></dl></details>
        <PressButton className="mt-xs" aria-expanded={expanded} aria-controls={expanded ? historyId : undefined} onClick={toggle}>
          {expanded ? "Hide history" : "View history"}<span className="sr-only"> of bottle {refText}</span>
        </PressButton>
      </div>
    </div>
    {expanded ? <div id={historyId} className="mt-sm min-w-0">
      <BottleHistory actorUserId={data.actorUserId} scope={data.scope} bottleId={item.bottleId} readOnly />
    </div> : null}
  </li>;
}
