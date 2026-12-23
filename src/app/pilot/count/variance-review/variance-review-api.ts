import { z } from "zod";
import { custodyScopeSchema, sameScope, type CustodyScope } from "@/domains/custody/contract";
import { varianceReviewSchema, type VarianceReviewView } from "./variance-review-view";
import { readFetch } from "@/lib/pilot/read-fetch";

const answerSchema = varianceReviewSchema.extend({ actorUserId: z.string(), scope: custodyScopeSchema });

export type VarianceReviewLoad =
  | { kind: "loaded"; view: VarianceReviewView }
  /** `other-account`: the answer names another person or venue, so none of it is shown. */
  | { kind: "signed-out" | "denied" | "unavailable" | "other-account" };

/** Reads the newest count comparison for one person at one venue. Nothing is written. */
export async function loadVarianceReview(actorUserId: string, scope: CustodyScope, signal?: AbortSignal): Promise<VarianceReviewLoad> {
  try {
    const query = new URLSearchParams({ businessId: scope.tenantId, venueId: scope.venueId });
    const response = await readFetch(`/api/pilot/reconciliation?${query}`, { cache: "no-store", signal });
    if (response.status === 401) return { kind: "signed-out" };
    if (response.status === 403) return { kind: "denied" };
    if (!response.ok) return { kind: "unavailable" };
    const answer = answerSchema.safeParse(await response.json());
    if (!answer.success) return { kind: "unavailable" };
    if (answer.data.actorUserId !== actorUserId || !sameScope(answer.data.scope, scope)) return { kind: "other-account" };
    return { kind: "loaded", view: answer.data };
  } catch {
    return { kind: "unavailable" };
  }
}
