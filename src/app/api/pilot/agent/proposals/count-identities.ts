import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { agentId, countWineIdentitySchema, type AnyProposalView, type CountWineIdentity, type VenueScope } from "@/domains/agents";
import { noteFailure } from "@/lib/observability/note-failure";

const COLUMNS = "id,owner_tenant_id,origin_disposition_id,"
  + "disposition:receipt_line_dispositions!stock_lots_origin_disposition_id_owner_tenant_id_fkey!inner(id,owner_tenant_id,receipt_line_id,"
  + "line:receipt_lines!receipt_line_dispositions_receipt_line_id_owner_tenant_id_fkey!inner(id,owner_tenant_id,venue_id,identity_snapshot))";

const lotSchema = z.object({
  id: agentId, owner_tenant_id: agentId, origin_disposition_id: agentId,
  disposition: z.object({
    id: agentId, owner_tenant_id: agentId, receipt_line_id: agentId,
    line: z.object({
      id: agentId, owner_tenant_id: agentId, venue_id: agentId,
      identity_snapshot: z.object({
        producer_name: z.string(), wine_name: z.string(), vintage_kind: z.string(), vintage_year: z.number().nullable(), volume_ml: z.number(),
      }),
    }),
  }),
});

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** The wine of each lot, from its receipt line, on the caller's own session. One lot missing or out of place fails them all. */
async function readLotIdentities(client: SupabaseClient, scope: VenueScope, lotIds: readonly string[]): Promise<Map<string, CountWineIdentity>> {
  const { data, error } = await client.from("stock_lots").select(COLUMNS).eq("owner_tenant_id", scope.businessId).in("id", [...lotIds]);
  if (error) throw new Error("count_identity_unavailable", { cause: error });
  const found = new Map(z.array(lotSchema).parse(data).map((lot) => {
    const { disposition } = lot, { line } = disposition, snapshot = line.identity_snapshot;
    if (![lot.owner_tenant_id, disposition.owner_tenant_id, line.owner_tenant_id].every((id) => same(id, scope.businessId))
      || !same(line.venue_id, scope.venueId) || !same(lot.origin_disposition_id, disposition.id) || !same(disposition.receipt_line_id, line.id)) {
      throw new Error("count_identity_scope_mismatch");
    }
    return [lot.id.toLowerCase(), countWineIdentitySchema.parse({
      producerName: snapshot.producer_name, wineName: snapshot.wine_name, vintageKind: snapshot.vintage_kind,
      vintageYear: snapshot.vintage_year, volumeMl: snapshot.volume_ml,
    })];
  }));
  if (!lotIds.every((id) => found.has(id))) throw new Error("count_identity_incomplete");
  return found;
}

/**
 * Adds the producer, vintage and size to every item of a count, so a person can tell two vintages of one wine
 * apart. If they can't be read the count is returned as it was. The card on Today and Count then says so and holds
 * Confirm and Undo. The card in chat shows the names it has, and a decision there doesn't wait.
 */
export async function withCountIdentities(client: SupabaseClient, scope: VenueScope, proposal: AnyProposalView): Promise<AnyProposalView> {
  if (proposal.kind !== "count.commit") return proposal;
  try {
    const identities = await readLotIdentities(client, scope, [...new Set(proposal.items.map((item) => item.lotId.toLowerCase()))]);
    return { ...proposal, items: proposal.items.map((item) => ({ ...item, identity: identities.get(item.lotId.toLowerCase()) })) };
  } catch (error) {
    noteFailure(error);
    return proposal;
  }
}
