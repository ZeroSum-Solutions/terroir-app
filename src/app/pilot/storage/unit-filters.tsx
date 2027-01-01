"use client";

import { Check } from "lucide-react";
import { useId, type RefObject } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { SelectField } from "@/components/terroir-ui/select-field";
import { cn } from "@/lib/utils";
import { CARD, INPUT } from "../setup/setup-api";
import {
  isStorageSortOrder,
  STORAGE_SORT_OPTIONS,
  type StorageCapacityTotals,
  type StorageFilterCriteria,
  type StorageFilterMetadata,
  type StorageLookFilter,
  type StoragePlaceChoice,
  type StorageSortOrder,
  type StorageSpaceFilter,
} from "./unit-filter-model";
import { count } from "./unit-words";

export {
  buildStorageFilterMetadata,
  indexStorageUnits,
  selectStorageUnits,
  summarizeStorageCapacity,
  UNIT_FILTER_MIN_UNITS,
  type StorageLookFilter,
  type StoragePlaceChoice,
  type StorageSortOrder,
  type StorageSpaceFilter,
} from "./unit-filter-model";

const chipClass = (active: boolean) => cn(
  "inline-flex min-h-11 items-center gap-xs rounded-pill border px-md text-body-sm font-medium transition-colors focus-ring",
  active
    ? "border-ink bg-ink text-on-inverse forced-colors:border-2 forced-colors:underline forced-colors:underline-offset-4"
    : "border-edge bg-surface text-ink hover:border-ink",
);

/** Cellar-wide slot capacity summary with an accessible occupancy meter. */
export function StorageCapacitySummary({ summary }: { summary: StorageCapacityTotals }) {
  const headline = `${summary.filledSlots.toLocaleString("en")} of ${count(summary.totalSlots, "slot", "slots")} filled across ${count(summary.unitCount, "unit", "units")}`;
  const openLabel = summary.openSlots === 0 ? "All full" : `${summary.openSlots.toLocaleString("en")} open`;
  return (
    <section aria-label="Cellar capacity" className={`${CARD} grid gap-xs`}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-md gap-y-2xs">
        <p className="text-control font-medium text-ink">{headline}</p>
        <p className="text-body-sm text-ink-soft">{openLabel}</p>
      </div>
      <div
        role="meter"
        aria-label="Cellar slot occupancy"
        aria-valuemin={0}
        aria-valuemax={summary.meterMax}
        aria-valuenow={summary.filledSlots}
        aria-valuetext={`${headline}, ${openLabel}`}
        className="h-2 w-full overflow-hidden rounded-pill border border-edge bg-surface-sunken"
      >
        <div
          className="h-full rounded-pill bg-ink transition-[width] duration-200 forced-colors:bg-[Highlight]"
          style={{ width: `${summary.fillPercent}%` }}
        />
      </div>
    </section>
  );
}

/**
 * Decorative phrasing-only occupancy bar rendered inside a unit card link.
 * Marked aria-hidden because the exact text count sits directly above it inside the same link.
 */
export function UnitFillMeter({ fillPercent }: { fillPercent: number }) {
  return (
    <span
      aria-hidden="true"
      data-fill-pct={fillPercent}
      className="mt-2xs block h-1.5 w-full overflow-hidden rounded-pill border border-edge bg-surface-sunken"
    >
      <span
        className="block h-full rounded-pill bg-ink forced-colors:bg-[Highlight]"
        style={{ width: `${fillPercent}%` }}
      />
    </span>
  );
}

type FiltersProps = {
  sortRef: RefObject<HTMLSelectElement | null>;
  criteria: StorageFilterCriteria;
  sortOrder: StorageSortOrder;
  meta: StorageFilterMetadata;
  hasActiveControls: boolean;
  hasMatches: boolean;
  onSpace: (value: StorageSpaceFilter) => void;
  onLook: (value: StorageLookFilter) => void;
  onPlace: (value: StoragePlaceChoice | null) => void;
  onSort: (value: StorageSortOrder) => void;
  onClearAll: () => void;
};

/** Filter chips and place/sort selectors for narrowing a multi-unit cellar. */
export function StorageUnitFilters({
  sortRef,
  criteria,
  sortOrder,
  meta,
  hasActiveControls,
  hasMatches,
  onSpace,
  onLook,
  onPlace,
  onSort,
  onClearAll,
}: FiltersProps) {
  const placeId = useId();
  const sortId = useId();

  return (
    <section aria-label="Filter and sort units" className={`${CARD} grid gap-md`}>
      {meta.showSpaceChips ? (
        <div role="group" aria-label="Filter by available space" className="flex flex-wrap gap-xs">
          {([
            ["all", `All (${meta.spaceCounts.all})`],
            ["open", `Has open slots (${meta.spaceCounts.open})`],
            ["full", `Full (${meta.spaceCounts.full})`],
          ] as const).map(([value, label]) => {
            const active = criteria.space === value;
            return (
              <button key={value} type="button" aria-pressed={active} onClick={() => onSpace(value)} className={chipClass(active)}>
                {active ? <Check size={16} strokeWidth={2.25} aria-hidden="true" className="shrink-0" /> : null}
                <span>{label}</span>
              </button>
            );
          })}
        </div>
      ) : null}

      {meta.showLookChips ? (
        <div role="group" aria-label="Filter by storage type" className="flex flex-wrap gap-xs">
          <button
            type="button"
            aria-pressed={criteria.look === "all"}
            onClick={() => onLook("all")}
            className={chipClass(criteria.look === "all")}
          >
            {criteria.look === "all" ? <Check size={16} strokeWidth={2.25} aria-hidden="true" className="shrink-0" /> : null}
            <span>All types ({meta.lookAllCount})</span>
          </button>
          {meta.lookOptions.map((option) => {
            const active = criteria.look === option.look;
            return (
              <button
                key={option.look}
                type="button"
                aria-pressed={active}
                onClick={() => onLook(option.look)}
                className={chipClass(active)}
              >
                {active ? <Check size={16} strokeWidth={2.25} aria-hidden="true" className="shrink-0" /> : null}
                <span>{option.label} ({option.count})</span>
              </button>
            );
          })}
        </div>
      ) : null}

      <div className={cn("grid gap-sm", meta.showPlaceSelect ? "sm:grid-cols-2" : undefined)}>
        {meta.showPlaceSelect ? (
          <div className="grid gap-xs">
            <label htmlFor={placeId} className="text-control font-medium">Filter by place</label>
            <SelectField
              id={placeId}
              className={cn(INPUT, "mt-0")}
              value={criteria.place?.placeId ?? ""}
              onChange={(event) => {
                const nextId = event.target.value;
                if (!nextId) {
                  onPlace(null);
                  return;
                }
                const picked = meta.placeOptions.find((item) => item.placeId === nextId);
                onPlace(picked ? { placeId: picked.placeId, label: picked.label } : null);
              }}
            >
              <option value="">All places ({meta.placeAllCount})</option>
              {meta.placeOptions.map((option) => (
                <option key={option.placeId} value={option.placeId}>
                  {option.label} ({option.count})
                </option>
              ))}
            </SelectField>
          </div>
        ) : null}

        <div className="grid gap-xs">
          <label htmlFor={sortId} className="text-control font-medium">Sort units</label>
          <SelectField
            ref={sortRef}
            id={sortId}
            className={cn(INPUT, "mt-0")}
            value={sortOrder}
            onChange={(event) => {
              if (isStorageSortOrder(event.target.value)) onSort(event.target.value);
            }}
          >
            {STORAGE_SORT_OPTIONS.map(([value, label]) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </SelectField>
        </div>
      </div>

      {hasActiveControls && hasMatches ? (
        <div className="flex justify-end">
          <PressButton size="sm" onClick={onClearAll}>Clear filters</PressButton>
        </div>
      ) : null}
    </section>
  );
}
