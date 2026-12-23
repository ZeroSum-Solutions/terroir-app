import { z } from "zod";
import type { ReceivingDb } from "./receiving-catalog";
import { custodyId } from "@/domains/custody/contract";
import type { PosRequest } from "@/domains/pilot/pos/contract";
import { posSourceFamily } from "@/domains/pilot/pos/mapping-source-family";

const PAGE_ROWS = 1_000;
const saleRow = z.object({ id: custodyId, source_system: z.string(), source_event_id: z.string(), source_revision: z.string() });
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
  const rows = async <T>(table: string, columns: string, row: z.ZodType<T>, column: string, value: string) => {
    const { data, error } = await client.from(table).select(columns)
      .eq("owner_tenant_id", request.scope.tenantId).eq("venue_id", request.scope.venueId).eq(column, value).order("id").range(0, PAGE_ROWS - 1);
    const parsed = z.array(row).safeParse(data);
    if (error || !parsed.success) throw new Error("pos_uncertain");
    return parsed.data;
  };
  const saved = await rows("pilot_pos_links", "observation_id,physical_event_id", linkRow, "observation_id", command.observationId);
  if (saved.some(link => link.physical_event_id === command.physicalEventId)) return;
  const [sale] = await rows("pilot_pos_observations", "id,source_system,source_event_id,source_revision", saleRow, "id", command.observationId);
  if (!sale) return;
  const versions = await rows("pilot_pos_observations", "id,source_system,source_event_id,source_revision", saleRow, "source_event_id", sale.source_event_id);
  if (versions.some(other => other.source_revision !== sale.source_revision && posSourceFamily(other.source_system) === posSourceFamily(sale.source_system))) throw new Error("pos_rejected");
}
