import { z } from "zod";

import { custodyId, type CustodyScope } from "@/domains/custody/contract";
import { lossesRangeSchema, lossesSchema, type Losses, type LossesRange } from "@/domains/custody/losses";
import { micros } from "@/domains/pilot/reconciliation/contract";
import { stockIdentityFromSnapshot } from "./physical-stock";
import type { ReceivingDb } from "./receiving-catalog";

const reply = z.strictObject({
  version: z.literal(1), kind: z.literal("losses"), tenantId: custodyId, venueId: custodyId, from: z.string(), to: z.string(),
  entryCount: z.number().int(), totals: z.array(z.unknown()), entries: z.array(z.looseObject({ identity: z.unknown() })),
});
export class LossesReadError extends Error {
  constructor(readonly code: "LOSSES_DENIED" | "LOSSES_RANGE_INVALID" | "LOSSES_UNAVAILABLE") { super(code); this.name = "LossesReadError"; }
}

/** What a venue lost or gave away in a period. The database checks access and adds the totals. */
export async function readPilotLosses(client: ReceivingDb, actorUserId: string, scope: CustodyScope, range: LossesRange): Promise<Losses> {
  const parsed = lossesRangeSchema.safeParse(range);
  if (!parsed.success) throw new LossesReadError("LOSSES_RANGE_INVALID");
  const { from, to, limit } = parsed.data;
  const { data, error } = await client.rpc("pilot_read_losses", {
    p_tenant_id: scope.tenantId, p_venue_id: scope.venueId, p_from: from, p_to: to, p_limit: limit,
  });
  if (error) {
    throw new LossesReadError(error.message === "LOSSES_DENIED" || error.message === "LOSSES_RANGE_INVALID" ? error.message : "LOSSES_UNAVAILABLE");
  }
  try {
    const row = reply.parse(data);
    if (row.tenantId !== scope.tenantId || row.venueId !== scope.venueId
      || micros(row.from) !== micros(from) || micros(row.to) !== micros(to)
      // A short list is only ever short because of the limit. Anything else is a read that lost entries.
      || row.entries.length !== Math.min(row.entryCount, limit)) throw new Error("losses_scope_mismatch");
    return lossesSchema.parse({ version: 1, actorUserId, scope, from: row.from, to: row.to, entryCount: row.entryCount, totals: row.totals,
      entries: row.entries.map((entry) => ({ ...entry, identity: stockIdentityFromSnapshot(entry.identity) })),
      truncated: row.entries.length < row.entryCount });
  } catch { throw new LossesReadError("LOSSES_UNAVAILABLE"); }
}
