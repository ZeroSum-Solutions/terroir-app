"use client";

import { useState } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import type { PriceSeries } from "@/domains/pilot/pricing/contract";
import { NO_PRICE, pricesInEffect } from "@/domains/pilot/pricing/words";
import type { Sent } from "../setup/setup-api";
import { accessLost, readPrices, type Asked } from "./list-api";
import { EVERY_MS, useReading } from "./use-reading";

/** What guests pay for one wine at this venue now, for a screen about something else. Never a cost. */
export function ListPrices({ actorUserId, scope: { tenantId, venueId }, packageId }: { actorUserId: string; scope: { tenantId: string; venueId: string }; packageId: string }) {
  // Another wine, venue or person starts from nothing: no answer to the one before can reach it.
  return <WinePrices key={[actorUserId, tenantId, venueId, packageId].join(":")} asked={{ businessId: tenantId, venueId, accountId: actorUserId }} packageId={packageId} />;
}

function WinePrices({ asked, packageId }: { asked: Asked; packageId: string }) {
  const [answer, setAnswer] = useState<Sent<PriceSeries[]> | null>(null);
  const { loading, failed, again } = useReading(async (newest, unsure) => {
    const now = await readPrices(asked, [packageId]);
    if (!newest()) return "stop";
    // A price that was true a minute ago stays, named as such, but not when access was being checked.
    setAnswer((was) => now.ok || accessLost(now) || unsure || !was?.ok ? now : was);
    return now.ok ? EVERY_MS : accessLost(now) ? "stop" : "failed";
  });
  const sent = loading ? null : answer;
  if (!sent) return <p role="status" className="mt-xs text-control text-ink-soft">Reading the list price…</p>;
  if (!sent.ok) return <div className="mt-xs flex flex-wrap items-center gap-sm text-control">
    <p role="status">{accessLost(sent) ? "This account can’t see the list price here." : "The list price couldn’t be read."}</p>
    {accessLost(sent) ? null : <PressButton size="sm" onClick={again}>Read the price again</PressButton>}
  </div>;
  const now = pricesInEffect(sent.data, packageId);
  return <p className="mt-xs break-words text-control tabular-nums">{failed ? "List price when last read" : "List price now"}: {now.length === 0 ? NO_PRICE
    : now.map((item, index) => <span key={item.priceId}>{index > 0 ? "; " : ""}{item.serving} <strong>{item.price}</strong> {item.tax}</span>)}</p>;
}
