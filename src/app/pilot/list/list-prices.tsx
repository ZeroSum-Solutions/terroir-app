"use client";

import { PressButton } from "@/components/terroir-ui/press-button";
import { NO_PRICE, pricesInEffect } from "@/domains/pilot/pricing/words";
import { accessLost, readPrices } from "./list-api";
import { useWineAnswer } from "./use-wine-answer";

/** What guests pay for one wine at this venue now, for a screen about something else. Never a cost. */
export function ListPrices({ actorUserId, scope, packageId }: { actorUserId: string; scope: { tenantId: string; venueId: string }; packageId: string }) {
  const { sent, old, retry } = useWineAnswer(readPrices, { businessId: scope.tenantId, venueId: scope.venueId, accountId: actorUserId }, packageId);
  if (!sent) return <p role="status" className="mt-xs text-control text-ink-soft">Reading the list price…</p>;
  if (!sent.ok) return <div className="mt-xs flex flex-wrap items-center gap-sm text-control">
    <p role="status">{accessLost(sent) ? "This account can’t see the list price here." : "The list price couldn’t be read."}</p>
    {accessLost(sent) ? null : <PressButton size="sm" onClick={retry}>Read the price again</PressButton>}
  </div>;
  const now = pricesInEffect(sent.data, packageId);
  return <p className="mt-xs break-words text-control tabular-nums">{old ? "List price when last read" : "List price now"}: {now.length === 0 ? NO_PRICE
    : now.map((item, index) => <span key={item.priceId}>{index > 0 ? "; " : ""}{item.serving} <strong>{item.price}</strong> {item.tax}</span>)}</p>;
}
