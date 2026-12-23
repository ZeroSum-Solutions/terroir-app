"use client";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { CustodyScope } from "@/domains/custody/contract";
import type { ExactBottleItem, PagedStockItem } from "@/domains/custody/stock-page";
import { ExactBottleDrilldown } from "./exact-bottle-drilldown";

function formatVintage(item: PagedStockItem): string {
  if (item.identity.vintageKind === "non_vintage") return "NV";
  return item.identity.vintageYear !== null ? String(item.identity.vintageYear) : "Vintage unknown";
}

export function StockSummaryRow({
  item,
  isOpen,
  actorUserId,
  scope,
  onToggleInspect,
  onSelectBottle,
  onSelectExactBottle,
}: {
  item: PagedStockItem;
  isOpen: boolean;
  actorUserId: string;
  scope: CustodyScope;
  onToggleInspect: () => void;
  onSelectBottle?: (bottleId: string) => void;
  onSelectExactBottle?: (bottle: ExactBottleItem) => void;
}) {
  // The summary (0174) lists a tracked lot's sealed bottles twice: as the lot's sealed balance and as a group of
  // tracked bottles with that same count. The two sort far apart, so each group says so without seeing
  // the other row. A lot whose stock account is switched off has the group only, so the words must hold there too.
  const trackedSealed = item.kind === "group" && item.status === "sealed";
  return (
    <li className="min-w-0 rounded-card border border-rule p-sm">
      <p className="break-words font-serif text-subheading">{item.identity.wineName}</p>
      <p className="break-words text-control">
        {item.identity.producerName} · {formatVintage(item)} · {item.identity.volumeMl} ml
      </p>
      {trackedSealed ? (
        <p className="break-words text-control text-ink-soft">
          {item.locationLabel} · <span className="font-mono">{item.bottleCount}</span> sealed{" "}
          {item.bottleCount === 1 ? "bottle" : "bottles"} tracked one by one. If this wine’s sealed stock here is also
          listed as its own line, it’s the same bottles: count them once.
        </p>
      ) : <p className="break-words text-control text-ink-soft">
        {item.locationLabel} · {item.status} · <span className="font-mono">{item.bottleCount}</span>{" "}
        {item.bottleCount === 1 ? "bottle" : "bottles"}
        {item.remainingMl !== null ? ` · ${item.remainingMl} ml` : ""}
      </p>}
      {item.representativeBottleId ? (
        <p className="break-all text-control text-ink-soft">
          Display sample only: <span className="font-mono">{item.representativeBottleId.slice(-8)}</span>
        </p>
      ) : null}
      <PressButton
        className="mt-sm max-w-full whitespace-normal"
        aria-label={`Inspect exact bottles for ${item.identity.wineName} at ${item.locationLabel}`}
        onClick={onToggleInspect}
      >
        Inspect exact bottles
      </PressButton>
      {isOpen ? (
        <ExactBottleDrilldown
          actorUserId={actorUserId}
          scope={scope}
          packageId={item.identity.packageId}
          placeId={item.custodyLocationId}
          wineLabel={item.identity.wineName}
          onSelectBottle={onSelectBottle}
          onSelectExactBottle={onSelectExactBottle}
          onClose={onToggleInspect}
        />
      ) : null}
    </li>
  );
}
