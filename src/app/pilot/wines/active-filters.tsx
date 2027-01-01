"use client";

import { X } from "lucide-react";

import { WINE_STYLES, type WineStyle } from "@/domains/pilot/wines/port";
import { ASKED_KEYS, type Asked, type AskedKey } from "./find-address";

const ORDER_LABELS: Record<string, string> = {
  oldest: "Oldest vintage first",
  newest: "Newest vintage first",
};

type Chip = { key: AskedKey; label: string; removeLabel: string };

function chipFor(key: AskedKey, value: string): Chip {
  switch (key) {
    case "text":
      return { key, label: `Search: “${value}”`, removeLabel: `Remove search “${value}”` };
    case "style": {
      const name = WINE_STYLES[value as WineStyle] ?? value;
      return { key, label: `Style: ${name}`, removeLabel: `Remove style filter ${name}` };
    }
    case "country":
      return { key, label: `Country: ${value}`, removeLabel: `Remove country filter ${value}` };
    case "region":
      return { key, label: `Region: ${value}`, removeLabel: `Remove region filter ${value}` };
    case "grape":
      return { key, label: `Grape: ${value}`, removeLabel: `Remove grape filter ${value}` };
    case "fromYear":
      return { key, label: `From ${value}`, removeLabel: `Remove from year ${value}` };
    case "toYear":
      return { key, label: `To ${value}`, removeLabel: `Remove to year ${value}` };
    case "order": {
      const name = ORDER_LABELS[value] ?? value;
      return { key, label: `Order: ${name}`, removeLabel: `Remove sort order ${name}` };
    }
  }
}

/** Removable summary chips for the currently applied wine search and browse filters. */
export function ActiveFilters({ asked, onFind }: { asked: Asked; onFind: (asked: Asked) => void }) {
  const chips = ASKED_KEYS.flatMap((key) => {
    const value = asked[key];
    return value ? [chipFor(key, value)] : [];
  });
  if (chips.length === 0) return null;

  function remove(key: AskedKey) {
    const next: Asked = { ...asked };
    delete next[key];
    // Regions belong to a single country, so clearing country clears its region too.
    if (key === "country") delete next.region;
    onFind(next);
  }

  return (
    <div role="region" aria-label="Active filters" className="flex flex-wrap items-center gap-xs">
      {chips.map((chip) => (
        <button
          key={chip.key}
          type="button"
          aria-label={chip.removeLabel}
          onClick={() => remove(chip.key)}
          className="inline-flex min-h-11 items-center gap-xs rounded-pill border border-edge bg-surface-raised px-sm text-body-sm font-medium text-ink transition-colors hover:border-ink focus-ring"
        >
          <span>{chip.label}</span>
          <X size={16} strokeWidth={2} aria-hidden="true" className="shrink-0 text-ink-soft" />
        </button>
      ))}
      {chips.length > 1 ? (
        <button
          type="button"
          onClick={() => onFind({})}
          className="min-h-11 rounded-pill px-sm text-body-sm font-medium text-ink-soft underline underline-offset-4 transition-colors hover:text-ink focus-ring"
        >
          Clear all
        </button>
      ) : null}
    </div>
  );
}
