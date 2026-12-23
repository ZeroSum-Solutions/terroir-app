import { bottleHistorySchema, type BottleHistory } from "@/domains/custody/bottle-history";
import { sameScope, type CustodyScope } from "@/domains/custody/contract";
import { readFetch } from "@/lib/pilot/read-fetch";
import { scopeQuery } from "./physical-client-api";

export type HistoryRead = { kind: "loaded"; history: BottleHistory } | { kind: "unavailable" | "denied" };
/** One bottle's whole history, as this person may see it at this venue. Anything else counts as unread. */
export async function readBottleHistory(actorUserId: string, scope: CustodyScope, bottleId: string, signal?: AbortSignal): Promise<HistoryRead> {
  try {
    const response = await readFetch(`/api/pilot/physical/history${scopeQuery({ businessId: scope.tenantId, venueId: scope.venueId })}&bottleId=${encodeURIComponent(bottleId)}`, { cache: "no-store", signal });
    if (response.status === 401 || response.status === 403) return { kind: "denied" };
    const parsed = bottleHistorySchema.safeParse(await response.json());
    return response.ok && parsed.success && parsed.data.actorUserId === actorUserId && sameScope(parsed.data.scope, scope) && parsed.data.bottle.bottleId === bottleId
      ? { kind: "loaded", history: parsed.data } : { kind: "unavailable" };
  } catch { return { kind: "unavailable" }; }
}
