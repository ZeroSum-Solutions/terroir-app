"use client";
import { useEffect, useState } from "react";
import type { CostCurrency } from "@/domains/pilot/receiving/cost";
import { readSettings } from "../setup/venue-settings/settings-api";
import type { useReceivingCost } from "./use-receiving-cost";

/** Beside the currency of an open cost: says when it isn't the venue's. Settings that can't be read, or name none, warn of nothing. */
export function CurrencyWarning({ scope, currency }: { scope: ReturnType<typeof useReceivingCost>["scope"]; currency: CostCurrency }) {
  const account = scope?.actorUserId, businessId = scope?.businessId, venueId = scope?.venueId;
  const [known, setKnown] = useState<{ venueId: string; currency: CostCurrency | null } | null>(null);
  // Read again for every other choice, because an owner may have changed the venue's currency meanwhile.
  useEffect(() => {
    if (!account || !businessId || !venueId) return;
    const control = new AbortController();
    void readSettings({ businessId, venueId }, account, control.signal).then((sent) => {
      if (!control.signal.aborted) setKnown(sent.ok ? { venueId, currency: sent.data.currency } : null);
    });
    return () => control.abort();
  }, [account, businessId, venueId, currency]);
  if (!known?.currency || known.venueId !== venueId || known.currency === currency) return null;
  return <p role="alert" className="text-body-sm text-risk-ink">This venue records costs in {known.currency}, so a cost in {currency} can’t be saved.</p>;
}
