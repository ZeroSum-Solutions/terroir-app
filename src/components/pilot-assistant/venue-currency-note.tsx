"use client";
import { useEffect, useState } from "react";
import { readSettings } from "@/app/pilot/setup/venue-settings/settings-api";
import type { CostCurrency } from "@/domains/pilot/receiving/cost";

/** Beside a suggested delivery refused for its currency: which one the venue uses. Any other failure reads and shows nothing. */
export function VenueCurrencyNote({ failureCode, scope, className }: { failureCode: string | null; scope: { businessId: string; venueId?: string | null }; className?: string }) {
  const { businessId, venueId } = scope, wanted = failureCode === "STOCK_CURRENCY_MISMATCH";
  const [known, setKnown] = useState<{ venueId: string; currency: CostCurrency | null } | null>(null);
  useEffect(() => {
    if (!wanted || !venueId) return;
    const control = new AbortController();
    void readSettings({ businessId, venueId }, null, control.signal).then((sent) => { if (!control.signal.aborted && sent.ok) setKnown({ venueId, currency: sent.data.currency }); });
    return () => control.abort();
  }, [wanted, businessId, venueId]);
  return wanted && known?.currency && known.venueId === venueId ? <p className={className}>This venue records costs in {known.currency}.</p> : null;
}
