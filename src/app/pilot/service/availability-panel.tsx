"use client";

import { useCallback, useState, useSyncExternalStore, type ReactNode } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { availabilityFreshness, summarizeAvailability, type AvailabilityReadState } from "@/domains/custody/availability";
import type { StockWorkspace } from "@/domains/custody/stock-read";
import { timeInSentence } from "./service-words";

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

/** One line: how fresh the stock on this screen is, and a way to refresh it. Quantities live under “Stock by wine”. */
export function AvailabilityPanel({ data, refresh, readState = "current", children }: {
  children?: ReactNode; data: StockWorkspace; refresh: () => void; readState?: AvailabilityReadState;
}) {
  const [clock] = useState(observationClock);
  const observationKey = `${data.observation?.startedAt ?? ""}:${data.observation?.completedAt ?? ""}`;
  const subscribe = useCallback((notify: () => void) => clock.subscribe(observationKey, notify), [clock, observationKey]);
  const now = useSyncExternalStore(subscribe, clock.snapshot, clock.serverSnapshot);
  const freshness = availabilityFreshness(data.observation, now, readState);
  let rows: ReturnType<typeof summarizeAvailability> | undefined;
  try { rows = summarizeAvailability(data); } catch { /* Conflicting identities never become zero stock. */ }
  const as = data.observation ? timeInSentence(data.observation.completedAt, new Date(now || data.observation.completedAt)) : "";
  return <section aria-label="Stock freshness" className="flex items-center justify-between gap-sm">
    <div className="min-w-0">{children}<p role="status" aria-label="Availability freshness" className={`min-w-0 text-control ${freshness === "stale" || !rows ? "text-risk-ink" : "text-ink-soft"}`}>
      {!rows ? "Stock can’t be shown: records changed while loading. Refresh stock."
        : freshness === "stale" ? `Stock may be out of date${as ? ` (loaded ${as})` : ""}. Refresh before relying on it.`
        : freshness === "refreshing" ? "Refreshing… showing the stock you loaded before."
        : freshness === "unavailable" ? "Load time unknown. Refresh stock."
        : rows.length === 0 ? `No stock recorded here yet${as ? ` (as of ${as})` : ""}.`
        : `Stock as of ${as}.`}</p></div>
    <PressButton className="shrink-0" onClick={refresh} busy={readState === "refreshing"}>Refresh stock</PressButton>
  </section>;
}
