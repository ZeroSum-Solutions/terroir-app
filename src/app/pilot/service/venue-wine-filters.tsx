"use client";

import { Check } from "lucide-react";
import type { AvailabilityRow } from "@/domains/custody/availability";
import type { VenueWine } from "@/domains/custody/venue-wines";
import { cn } from "@/lib/utils";

export type VenueWineStockFilter = "all" | "open" | "unprepared" | "sealed";
export type VenueWineStockCounts = Record<VenueWineStockFilter, number>;
export type VenueWineStockEvidence = ReadonlyMap<string, { hasSealed: boolean; hasUnprepared: boolean }>;

const OPTIONS: readonly { value: VenueWineStockFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "open", label: "Open bottles" },
  { value: "unprepared", label: "Not set up yet" },
  { value: "sealed", label: "Sealed bottles" },
];

/**
 * Collects confirmed positive sealed/unprepared evidence per wine from non-conflicting
 * place rows in scope. This keeps a wine with confirmed stock in one place (and an
 * unknown balance in another) visible in stock-state filters while totals stay Unknown.
 */
export function buildStockEvidence(rows: readonly AvailabilityRow[], activePlace: string): VenueWineStockEvidence {
  const index = new Map<string, { hasSealed: boolean; hasUnprepared: boolean }>();
  for (const row of rows) {
    if (row.conflicting) continue;
    if (activePlace && row.custodyLocationId !== activePlace) continue;
    const hasSealed = row.sealedPackages !== null && row.sealedPackages > 0;
    const hasUnprepared = row.unmaterializedPackages !== null && row.unmaterializedPackages > 0;
    if (!hasSealed && !hasUnprepared) continue;
    const current = index.get(row.packageId);
    if (current) {
      current.hasSealed ||= hasSealed;
      current.hasUnprepared ||= hasUnprepared;
    } else {
      index.set(row.packageId, { hasSealed, hasUnprepared });
    }
  }
  return index;
}

/** Unknown or conflicting counts never match a positive stock-state filter unless a non-conflicting place confirms stock. */
export function matchesStockFilter(
  wine: VenueWine,
  filter: VenueWineStockFilter,
  evidence?: VenueWineStockEvidence,
): boolean {
  if (filter === "all") return true;
  if (filter === "open") return wine.openBottles > 0;
  const known = evidence?.get(wine.packageId);
  if (filter === "unprepared") {
    return (known?.hasUnprepared ?? false) || (wine.unpreparedPackages !== null && wine.unpreparedPackages > 0);
  }
  return (known?.hasSealed ?? false) || (wine.sealedPackages !== null && wine.sealedPackages > 0);
}

/** Filters venue wines by bottle stock state without mutating the input list. */
export function filterByStockState(
  wines: readonly VenueWine[],
  filter: VenueWineStockFilter,
  evidence?: VenueWineStockEvidence,
): VenueWine[] {
  if (filter === "all") return [...wines];
  return wines.filter((wine) => matchesStockFilter(wine, filter, evidence));
}

/** Counts wines per stock-state filter in one pass over the query-matched list. */
export function countStockStates(
  wines: readonly VenueWine[],
  evidence?: VenueWineStockEvidence,
): VenueWineStockCounts {
  const counts: VenueWineStockCounts = { all: wines.length, open: 0, unprepared: 0, sealed: 0 };
  for (const wine of wines) {
    if (matchesStockFilter(wine, "open", evidence)) counts.open += 1;
    if (matchesStockFilter(wine, "unprepared", evidence)) counts.unprepared += 1;
    if (matchesStockFilter(wine, "sealed", evidence)) counts.sealed += 1;
  }
  return counts;
}

const chipClass = (active: boolean) => cn(
  "inline-flex min-h-11 items-center gap-xs rounded-pill border px-md text-body-sm font-medium transition-colors focus-ring",
  active
    ? "border-ink bg-ink text-on-inverse forced-colors:border-2 forced-colors:underline forced-colors:underline-offset-4"
    : "border-edge bg-surface text-ink hover:border-ink",
);

type Props = {
  value: VenueWineStockFilter;
  counts: VenueWineStockCounts;
  onChange: (next: VenueWineStockFilter) => void;
};

/** One-tap stock-state filter chips for narrowing the service wine list on mobile and desktop. */
export function VenueWineStateChips({ value, counts, onChange }: Props) {
  return (
    <div role="group" aria-label="Filter by stock state" className="mt-sm flex flex-wrap gap-xs">
      {OPTIONS.map((option) => {
        const active = value === option.value;
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(option.value)}
            className={chipClass(active)}
          >
            {active ? <Check size={16} strokeWidth={2.25} aria-hidden="true" className="shrink-0" /> : null}
            <span>{option.label} ({counts[option.value]})</span>
          </button>
        );
      })}
    </div>
  );
}
