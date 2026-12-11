"use client";

import { useCallback, useState, useSyncExternalStore } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { availabilityFreshness, summarizeAvailability, type AvailabilityReadState } from "@/domains/custody/availability";
import type { StockWorkspace } from "@/domains/custody/stock-read";

function observationClock() {
  let current = 0;
  let observationKey = "";
  return {
    snapshot: () => current,
    serverSnapshot: () => 0,
    subscribe: (key: string, notify: () => void) => {
      observationKey = key;
      const sample = () => { if (observationKey === key) { current = Date.now(); notify(); } };
      sample();
      const timer = setInterval(sample, 15_000);
      return () => clearInterval(timer);
    },
  };
}

export function AvailabilityPanel({ data, refresh, readState = "current" }: {
  data: StockWorkspace; refresh: () => void; readState?: AvailabilityReadState;
}) {
  const [clock] = useState(observationClock);
  const observationKey = `${data.observation?.startedAt ?? ""}:${data.observation?.completedAt ?? ""}`;
  const subscribe = useCallback((notify: () => void) => clock.subscribe(observationKey, notify), [clock, observationKey]);
  const now = useSyncExternalStore(subscribe, clock.snapshot, clock.serverSnapshot);
  const freshness = availabilityFreshness(data.observation, now, readState);
  let rows: ReturnType<typeof summarizeAvailability> | undefined;
  try { rows = summarizeAvailability(data); } catch { /* Conflicting identities never become zero stock. */ }
  return <section aria-labelledby="availability-heading" className="rounded-card border border-edge bg-surface p-md">
    <div className="flex flex-wrap items-center justify-between gap-sm"><h3 id="availability-heading" className="font-serif text-subheading">Observed availability</h3>
      <PressButton onClick={refresh} busy={readState === "refreshing"}>Refresh stock read</PressButton></div>
    <p role="status" aria-label="Availability freshness" className={`mt-sm text-control ${freshness === "stale" || !rows ? "text-risk-ink" : "text-ink-soft"}`}>
      {!rows ? "Availability unavailable: records do not agree. Refresh the stock read."
        : freshness === "stale" ? "Stale observation. Refresh before relying on these quantities."
        : freshness === "refreshing" ? "Refreshing. These quantities belong to the previous observation."
        : freshness === "unavailable" ? "Observation time unavailable. Refresh to obtain a dated read."
        : "Current observation. Quantities can change after the read."}</p>
    {data.observation ? <p className="mt-xs break-words text-control text-grey">Observed across <time dateTime={data.observation.startedAt}>{data.observation.startedAt}</time> to <time dateTime={data.observation.completedAt}>{data.observation.completedAt}</time>. Records may change during these separate queries.</p> : null}
    <p className="mt-xs text-control text-grey">Sealed packages include prepared sealed bottles once. Open bottles and their remaining ml are separate. Missing sealed balances are unknown, not zero.</p>
    {rows?.length === 0 ? <p className="mt-md text-control">No current stock records observed. This read does not establish zero for every package and place.</p> : null}
    {rows && rows.length > 0 ? <ul aria-label="Availability by package and place" className="mt-md grid gap-sm">
      {rows.map((row) => <li key={row.key} data-availability-key={row.key} className="min-w-0 rounded-card border border-rule p-sm">
        <p className="break-words text-control font-medium text-mark">{row.locationLabel}</p>
        <h4 className="mt-xs break-words font-serif text-subheading">{row.identity.wineName}</h4>
        <p className="break-words text-control text-ink-soft">{row.identity.producerName} · {row.identity.vintageKind === "non_vintage" ? "NV" : row.identity.vintageYear ?? "Vintage unknown"} · {row.identity.volumeMl} ml</p>
        <details className="mt-xs text-control"><summary className="min-h-11 cursor-pointer py-sm focus-ring">Exact package and place IDs</summary><p className="break-all font-mono">Package {row.packageId}<br />Place {row.custodyLocationId}</p></details>
        {row.conflicting ? <p className="mt-sm text-control text-risk-ink">Records changed during the read. Sealed totals are unavailable; refresh.</p> : <dl className="mt-sm grid grid-cols-2 gap-sm text-control">
          <div><dt className="text-ink-soft">Sealed packages</dt><dd className="font-mono">{row.sealedPackages ?? "Unknown"}{row.sealedPackages === 0 ? " · observed zero" : ""}</dd></div>
          <div><dt className="text-ink-soft">Prepared sealed</dt><dd className="font-mono">{row.preparedSealed}</dd></div>
          <div><dt className="text-ink-soft">Unprepared packages</dt><dd className="font-mono">{row.unmaterializedPackages ?? "Unknown"}</dd></div>
          <div><dt className="text-ink-soft">Open bottles</dt><dd className="font-mono">{row.openBottles}</dd></div>
          <div className="col-span-2"><dt className="text-ink-soft">Remaining open volume</dt><dd className="font-mono">{row.remainingOpenMl} ml</dd></div>
        </dl>}
      </li>)}
    </ul> : null}
  </section>;
}
