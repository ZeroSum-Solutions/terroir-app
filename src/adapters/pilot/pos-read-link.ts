import { z } from "zod";
import type { ReceivingDb } from "./receiving-catalog";
import { custodyId } from "@/domains/custody/contract";
import type { PosRequest } from "@/domains/pilot/pos/contract";
import { posFamilySystems } from "@/domains/pilot/pos/mapping-source-family";

const saleRow = z.object({ id: custodyId, source_system: z.string(), source_event_id: z.string(), source_revision: z.string() });
const versionRow = z.object({ id: custodyId });
const linkRow = z.object({ observation_id: custodyId, physical_event_id: custodyId });

/**
 * A sale can only be matched while its till record has one version. The screen checks that when it
 * loads; this checks it again when the match arrives, because someone may have saved a void or a
 * correction in between. A match that is already saved is left to the ledger, so sending the same
 * request again still gets its receipt. A failed read is never taken for a refusal.
 */
export async function assertOneSaleVersion(client: ReceivingDb, request: PosRequest) {
  const command = request.command;
  if (command.kind !== "link") return;
  const read = async <T>(row: z.ZodType<T>, query: PromiseLike<{ data: unknown; error: unknown }>) => {
    const { data, error } = await query;
    const parsed = z.array(row).safeParse(data);
    if (error || !parsed.success) throw new Error("pos_uncertain");
    return parsed.data;
  };
  const { tenantId, venueId } = request.scope;
  const isSaved = async () => (await read(linkRow, client.from("pilot_pos_links").select("observation_id,physical_event_id")
    .eq("owner_tenant_id", tenantId).eq("venue_id", venueId).eq("observation_id", command.observationId).eq("physical_event_id", command.physicalEventId).limit(1))).length > 0;
  if (await isSaved()) return;
  const [sale] = await read(saleRow, client.from("pilot_pos_observations").select("id,source_system,source_event_id,source_revision")
    .eq("owner_tenant_id", tenantId).eq("venue_id", venueId).eq("id", command.observationId).limit(1));
  if (!sale) return;
  // The database looks for the other version, so no number of unrelated records can push it off a page.
  const others = await read(versionRow, client.from("pilot_pos_observations").select("id")
    .eq("owner_tenant_id", tenantId).eq("venue_id", venueId).eq("source_event_id", sale.source_event_id)
    .in("source_system", posFamilySystems(sale.source_system)).neq("source_revision", sale.source_revision).limit(1));
  // This same match may have been saved while the check ran, and its retry must still get the receipt.
  if (others.length && !await isSaved()) throw new Error("pos_rejected");
}
