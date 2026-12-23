import { briefResponseSchema, type Brief } from "@/domains/agents/brief/contract";
import { scopeQuery, type VenueSelection } from "../today-api";
import { readFetch } from "@/lib/pilot/read-fetch";

export type BriefLoad = { kind: "loaded"; brief: Brief } | { kind: "unavailable" };

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Reads the advice for one venue. Anything but a complete answer for that venue is "unavailable", never "nothing to say". */
export async function loadBrief(scope: VenueSelection, signal?: AbortSignal): Promise<BriefLoad> {
  try {
    const response = await readFetch(`/api/pilot/brief${scopeQuery(scope)}`, { cache: "no-store", signal });
    if (!response.ok) return { kind: "unavailable" };
    const parsed = briefResponseSchema.safeParse(await response.json());
    if (!parsed.success || !same(parsed.data.scope.tenantId, scope.businessId) || !same(parsed.data.scope.venueId, scope.venueId)) {
      return { kind: "unavailable" };
    }
    return { kind: "loaded", brief: parsed.data.brief };
  } catch {
    return { kind: "unavailable" };
  }
}
