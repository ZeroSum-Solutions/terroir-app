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
  return (
    <li className="min-w-0 rounded-card border border-rule p-sm">
      <p className="break-words font-serif text-subheading">{item.identity.wineName}</p>
      <p className="break-words text-control">
        {item.identity.producerName} · {formatVintage(item)} · {item.identity.volumeMl} ml
      </p>
      <p className="break-words text-control text-ink-soft">
        {item.locationLabel} · {item.status} · <span className="font-mono">{item.bottleCount}</span>{" "}
        {item.bottleCount === 1 ? "bottle" : "bottles"}
        {item.remainingMl !== null ? ` · ${item.remainingMl} ml` : ""}
      </p>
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
