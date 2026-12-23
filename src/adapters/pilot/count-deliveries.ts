import { z } from "zod";
import { custodyId, type CustodyScope } from "@/domains/custody/contract";
import { countDeliveriesSchema } from "@/domains/custody/count-deliveries";
import type { ReceivingDb } from "./receiving-catalog";

const answerSchema = countDeliveriesSchema.extend({ version: z.literal(1), tenantId: custodyId, venueId: custodyId });
type RpcResult = { data: unknown; error: { code?: string | null } | null };

/** The venue's reversed deliveries and those counted to zero, on the caller's own session (0189). */
export async function readCountDeliveries(client: ReceivingDb, { tenantId, venueId }: CustodyScope): Promise<z.infer<typeof countDeliveriesSchema>> {
  const rpc: (fn: string, params: Record<string, unknown>) => PromiseLike<RpcResult> = (fn, params) => client.rpc(fn, params);
  const { data, error } = await rpc("pilot_read_count_deliveries", { p_tenant_id: tenantId, p_venue_id: venueId });
  if (error) throw new Error("count_deliveries_unavailable", { cause: error });
  const answer = answerSchema.parse(data);
  if (answer.tenantId !== tenantId || answer.venueId !== venueId) throw new Error("count_deliveries_scope_mismatch");
  return { reversed: answer.reversed, countedToZero: answer.countedToZero };
}
