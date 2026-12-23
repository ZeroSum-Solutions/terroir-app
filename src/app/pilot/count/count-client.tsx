"use client";
import type { VenueSelection } from "../service/physical-client-api";
import { StockWorkspaceLoader } from "../service/stock-workspace";
import { CountWorkspace } from "./count-workspace";
import { PosPanel } from "./pos-panel";
import { VarianceReviewLive } from "./variance-review/variance-review-live";

/** Loads the stock being counted and mounts the panels that sit beside the count. The count itself is in count-workspace.tsx. */
export function CountClient({ initialScope }: { initialScope?: VenueSelection }) {
  return <StockWorkspaceLoader initialScope={initialScope} preserveOnRefresh>{(data, refresh, readState) => <CountWorkspace data={data} refresh={refresh} readState={readState} panels={scope => {
    const panelKey = `${data.actorUserId}:${scope.actorId}:${scope.tenantId}:${scope.venueId}`;
    return <>
      <VarianceReviewLive key={`variance:${panelKey}`} actorUserId={data.actorUserId} scope={scope} stock={data} />
      {/* Mount point: sales records. */}
      <PosPanel key={panelKey} actorUserId={data.actorUserId} scope={scope} />
    </>;
  }} />}</StockWorkspaceLoader>;
}
