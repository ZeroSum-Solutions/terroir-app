"use client";

import { useEffect, useState } from "react";
import type { CustodyScope } from "@/domains/custody/contract";
import { pagedStockResponseSchema, type ExactBottleItem } from "@/domains/custody/stock-page";
import type { WeightRequest } from "@/domains/custody/weight/contract";
import type { VenueSelection } from "./physical-client-api";
import { StockBrowserPanel } from "./stock-browser";
import { WeightPourReviewCard } from "./weight-review";

const REF_BOTTLE_ID = "00000000-0000-4000-8000-000000000750";
const REF_LOT_ID = "00000000-0000-4000-8000-000000000751";
const REF_WINE_ID = "00000000-0000-4000-8000-000000000752";
const REF_PRIOR_READING_ID = "00000000-0000-4000-8000-000000000753";

type AuthorizedScope = { scopeKey: string; sessionEpoch: number; actorUserId: string; scope: CustodyScope };

/** Mounts large-cellar paged stock browsing and the weight-pour review calculator in /pilot/service. */
export function ServiceExtras({ initialScope }: { initialScope?: VenueSelection }) {
  const businessId = initialScope?.businessId;
  const venueId = initialScope?.venueId;
  const scopeKey = businessId && venueId ? `${businessId}:${venueId}` : "assigned";
  const [sessionEpoch, setSessionEpoch] = useState(0);
  const [auth, setAuth] = useState<AuthorizedScope | null>(null);

  useEffect(() => {
    const onSessionChanged = () => setSessionEpoch((n) => n + 1);
    window.addEventListener("terroir:session-changed", onSessionChanged);
    return () => window.removeEventListener("terroir:session-changed", onSessionChanged);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ mode: "paged", limit: "1" });
    if (businessId && venueId) {
      params.set("businessId", businessId);
      params.set("venueId", venueId);
    }
    void fetch(`/api/pilot/stock?${params.toString()}`, { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (controller.signal.aborted) return;
        if (!response.ok) return setAuth(null);
        const parsed = pagedStockResponseSchema.safeParse(await response.json().catch(() => null));
        if (controller.signal.aborted || !parsed.success) return !controller.signal.aborted && setAuth(null);
        const { actorUserId, scope } = parsed.data;
        if (businessId && venueId && (scope.tenantId !== businessId || scope.venueId !== venueId)) return setAuth(null);
        setAuth({ scopeKey, sessionEpoch, actorUserId, scope });
      })
      .catch(() => { if (!controller.signal.aborted) setAuth(null); });
    return () => controller.abort();
  }, [businessId, venueId, scopeKey, sessionEpoch]);

  if (!auth || auth.scopeKey !== scopeKey || auth.sessionEpoch !== sessionEpoch) return null;

  return (
    <ServiceExtrasSurface
      key={`${auth.actorUserId}:${auth.scope.actorId}:${auth.scope.tenantId}:${auth.scope.venueId}:${auth.sessionEpoch}`}
      actorUserId={auth.actorUserId}
      scope={auth.scope}
    />
  );
}

function ServiceExtrasSurface({ actorUserId, scope }: { actorUserId: string; scope: CustodyScope }) {
  const [selectedBottle, setSelectedBottle] = useState<ExactBottleItem | null>(null);
  const [appliedPourMl, setAppliedPourMl] = useState<number | null>(null);

  const weightBottle: WeightRequest["bottle"] = selectedBottle
    ? {
      tenantId: scope.tenantId, venueId: scope.venueId, bottleId: selectedBottle.bottleId,
      lotId: selectedBottle.lotId, wineId: selectedBottle.identity.wineId,
      capturedCapacityMl: selectedBottle.capturedCapacityMl, remainingMl: selectedBottle.remainingMl,
      stateVersion: selectedBottle.stateVersion, status: selectedBottle.status,
    }
    : {
      tenantId: scope.tenantId, venueId: scope.venueId, bottleId: REF_BOTTLE_ID,
      lotId: REF_LOT_ID, wineId: REF_WINE_ID, capturedCapacityMl: 750, remainingMl: 750,
      stateVersion: 1, status: "open",
    };

  const weightBaseline: WeightRequest["baseline"] = selectedBottle
    ? null
    : { kind: "sealed", bottleId: REF_BOTTLE_ID, recordedSealed: true, statedMl: 750, sealedDg: 12_525, corkAndCapsuleDg: 100 };

  const weightPrevious: WeightRequest["previous"] = selectedBottle
    ? { readingId: REF_PRIOR_READING_ID, bottleId: selectedBottle.bottleId, grams: "1252.5", closureDg: 0 }
    : { readingId: REF_PRIOR_READING_ID, bottleId: REF_BOTTLE_ID, grams: "1252.5", closureDg: 100 };

  const bottleLabel = selectedBottle
    ? `${selectedBottle.identity.producerName} · ${selectedBottle.identity.wineName} (${selectedBottle.locationLabel})`
    : "750 ml dry reference calculator — select an exact bottle above for live stock";

  return (
    <section aria-label="Cellar service tools" className="mt-lg space-y-lg">
      <StockBrowserPanel
        actorUserId={actorUserId}
        scope={scope}
        onSelectBottle={() => setAppliedPourMl(null)}
        onSelectExactBottle={(bottle) => { setSelectedBottle(bottle); setAppliedPourMl(null); }}
      />
      <WeightPourReviewCard
        scope={scope}
        bottle={weightBottle}
        bottleLabel={bottleLabel}
        wineType="dry"
        baseline={weightBaseline}
        previous={weightPrevious}
        onApplyManualMl={(pourMl) => setAppliedPourMl(pourMl)}
      />
      {appliedPourMl !== null ? (
        <p role="status" className="text-control text-ink-soft">
          Manual pour ready for Service form: <span className="font-mono">{appliedPourMl} ml</span>
          {selectedBottle ? ` (bottle …${selectedBottle.bottleId.slice(-8)})` : ""}.
        </p>
      ) : null}
    </section>
  );
}
