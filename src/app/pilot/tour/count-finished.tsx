import { ArrowRight } from "lucide-react";
import { PressButton } from "@/components/terroir-ui/press-button";
import type { CountEntries, TourWine } from "./types";

type FinishedCountProps = {
  wines: TourWine[];
  entries: CountEntries;
  onNew: () => void;
  onView: () => void;
};

/**
 * A finished count is a snapshot: read-only rows of what was counted. If a bin's
 * sealed stock has moved since, its row says so in plain text. It is not a live
 * region, and the change that moved the stock has its own change log item.
 */
export function FinishedCount({ wines, entries, onNew, onView }: FinishedCountProps) {
  return (
    <div className="flex min-w-0 flex-col gap-md">
      <ul aria-label="Counted bins" className="card-surface flex min-w-0 flex-col divide-y divide-rule rounded-card">
        {wines.map((item) => {
          const counted = entries[item.id]?.value ?? item.bottles;
          return (
            <li key={item.id} data-counted-row={item.id} className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-md gap-y-3xs p-md">
              <span className="min-w-0 flex-1 basis-40">
                <span className="block font-mono text-caption uppercase tracking-[0.18em] text-grey">Bin {item.bin}</span>
                <span className="block text-body text-ink">{item.name} {item.vintage}</span>
              </span>
              <span className="tabular text-body font-medium text-ink">Counted {counted}</span>
              {item.bottles !== counted ? (
                <span data-stale-line className="w-full min-w-0 break-words text-body-sm text-risk-ink">
                  Stock changed to {item.bottles} since counted.
                </span>
              ) : null}
            </li>
          );
        })}
      </ul>
      <div className="flex flex-wrap justify-end gap-xs">
        <PressButton onClick={onNew}>Start a new count</PressButton>
        <PressButton tone="primary" onClick={onView} className="inline-flex items-center gap-xs">
          View cellar
          <ArrowRight size={18} aria-hidden="true" />
        </PressButton>
      </div>
    </div>
  );
}
