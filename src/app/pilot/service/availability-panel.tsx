"use client";

import type { ReactNode } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { summarizeAvailability, type AvailabilityReadState } from "@/domains/custody/availability";
import type { StockWorkspace } from "@/domains/custody/stock-read";
import { timeInSentence } from "./service-words";
import { useStockFreshness } from "./stock-freshness";

/** One line: how fresh the stock on this screen is, and a way to refresh it. Quantities live under “Stock by wine”. */
export function AvailabilityPanel({ data, refresh, readState = "current", children }: {
  children?: ReactNode; data: StockWorkspace; refresh: () => void; readState?: AvailabilityReadState;
}) {
  const { now, freshness } = useStockFreshness(data.observation, readState);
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
