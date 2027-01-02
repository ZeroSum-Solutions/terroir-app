"use client";

import { Check } from "lucide-react";
import type { CollectionWorkspace } from "@/domains/pilot/collection/contract";
import { cn } from "@/lib/utils";
import { indexCollectionBottles, matchIndexedBottles, type IndexedCollectionBottle } from "./inventory-export";

type Bottle = CollectionWorkspace["bottles"][number];
type Photo = CollectionWorkspace["photos"][number];

export type CollectionStatusFilter = "" | Bottle["status"];
export type CollectionStatusCounts = { all: number; sealed: number; open: number; closed: number };

const PHOTO_PRIORITY: Record<Photo["semantics"], number> = { exact_bottle: 0, label: 1, representative: 2 };

const STATUS_OPTIONS: readonly { value: CollectionStatusFilter; key: keyof CollectionStatusCounts; label: string }[] = [
  { value: "", key: "all", label: "All" },
  { value: "sealed", key: "sealed", label: "Sealed" },
  { value: "open", key: "open", label: "Open" },
  { value: "closed", key: "closed", label: "Closed" },
];

function isPreferredPhoto(candidate: Photo, current: Photo): boolean {
  const rankDiff = PHOTO_PRIORITY[candidate.semantics] - PHOTO_PRIORITY[current.semantics];
  if (rankDiff !== 0) return rankDiff < 0;
  const recordedDiff = candidate.recordedAt.localeCompare(current.recordedAt);
  if (recordedDiff !== 0) return recordedDiff > 0;
  return candidate.id.localeCompare(current.id) > 0;
}

/** Picks each bottle's single highest-priority photograph in one O(P) pass. */
export function indexPrimaryPhotos(photos: readonly Photo[]): Map<string, Photo> {
  const best = new Map<string, Photo>();
  for (const photo of photos) {
    const existing = best.get(photo.bottleId);
    if (!existing || isPreferredPhoto(photo, existing)) best.set(photo.bottleId, photo);
  }
  return best;
}

/** Counts pre-matched bottles by status in one O(M) pass without re-normalizing text. */
export function countIndexedStatuses(matched: readonly IndexedCollectionBottle[]): CollectionStatusCounts {
  const counts: CollectionStatusCounts = { all: matched.length, sealed: 0, open: 0, closed: 0 };
  for (const entry of matched) {
    counts[entry.bottle.status] += 1;
  }
  return counts;
}

/** Convenience helper for counting bottles by status against query and place filters. */
export function countCollectionStatuses(
  data: CollectionWorkspace,
  query: string,
  locationId: string,
): CollectionStatusCounts {
  return countIndexedStatuses(matchIndexedBottles(indexCollectionBottles(data), query, locationId));
}

const chipClass = (active: boolean) => cn(
  "inline-flex min-h-11 items-center gap-xs rounded-pill border px-md text-body-sm font-medium transition-colors focus-ring",
  active
    ? "border-ink bg-ink text-on-inverse forced-colors:border-2 forced-colors:underline forced-colors:underline-offset-4"
    : "border-edge bg-surface text-ink hover:border-ink",
);

type Props = {
  value: string;
  counts: CollectionStatusCounts;
  onChange: (next: CollectionStatusFilter) => void;
};

/** One-tap bottle status filter chips for quickly narrowing a private collection. */
export function CollectionStatusChips({ value, counts, onChange }: Props) {
  return (
    <div role="group" aria-label="Filter by bottle status" className="flex flex-wrap gap-xs">
      {STATUS_OPTIONS.map((option) => {
        const active = value === option.value;
        return (
          <button
            key={option.key}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(option.value)}
            className={chipClass(active)}
          >
            {active ? <Check size={16} strokeWidth={2.25} aria-hidden="true" className="shrink-0" /> : null}
            <span>{option.label} ({counts[option.key]})</span>
          </button>
        );
      })}
    </div>
  );
}
