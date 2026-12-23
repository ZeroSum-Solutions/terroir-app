import { z } from "zod";
import { custodyScopeSchema, sameScope, type CustodyScope } from "@/domains/custody/contract";
import { countDeliveriesSchema, type CountDeliveries } from "@/domains/custody/count-deliveries";
import { readFetch } from "@/lib/pilot/read-fetch";

const answerSchema = countDeliveriesSchema.extend({ actorUserId: z.string(), scope: custodyScopeSchema });

/** The deliveries a count has to treat apart, or null when they can't be read within the limit. Count works without them. */
export async function loadCountDeliveries(actorUserId: string, scope: CustodyScope, signal?: AbortSignal): Promise<CountDeliveries | null> {
  try {
    const response = await readFetch(`/api/pilot/count/deliveries?${new URLSearchParams({ businessId: scope.tenantId, venueId: scope.venueId })}`, { cache: "no-store", signal });
    if (!response.ok) return null;
    const answer = answerSchema.parse(await response.json());
    if (answer.actorUserId !== actorUserId || !sameScope(answer.scope, scope)) return null;
    return { reversed: new Set(answer.reversed), countedToZero: new Set(answer.countedToZero) };
  } catch { return null; }
}
