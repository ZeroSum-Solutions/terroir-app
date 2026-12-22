import { receivingScopeSchema } from "@/domains/pilot/receiving/review-draft";
import { loadReceiptHistory } from "./history-api";
import type { PilotScopeView } from "./receiving-api";

/** Reads the receive and correct decisions the server makes for this person and venue. */
export async function loadReceiveAccess(scope: PilotScopeView, signal?: AbortSignal): Promise<{ canReceive: boolean; canCorrect: boolean }> {
  const partition = receivingScopeSchema.parse({ actorUserId: scope.actorUserId, businessId: scope.businessId, venueId: scope.venueId });
  const history = await loadReceiptHistory(partition, signal);
  return { canReceive: history.permissions.canReceive, canCorrect: history.permissions.canCorrect };
}
