import { z } from "zod";
import type { ReceivingDb } from "./receiving-catalog";
import { custodyId, type CustodyScope } from "@/domains/custody/contract";
import { chunked } from "./pos-window-read";
import { inTurns } from "./reconciliation/live-window-complete-read";

const PAGE_ROWS = 1_000;
const TOTAL_ROWS = 10_000;
const lineRow = z.object({
  id: custodyId, owner_tenant_id: custodyId, venue_id: custodyId, received_package_id: custodyId,
  identity_snapshot: z.object({
    package_id: custodyId, producer_name: z.string(), wine_name: z.string(),
    vintage_kind: z.enum(["unknown", "non_vintage", "year"]), vintage_year: z.number().int().nullable(), volume_ml: z.number().int(),
  }),
});

/**
 * What a wine was called when it was received, for sales and pours of a wine that is no longer on
 * the list. It names what already happened; it never makes the wine a choice for a new sale.
 */
export function readReceivedNames(client: ReceivingDb, scope: CustodyScope, packageIds: readonly string[]) {
  return inTurns(chunked(packageIds).map(chunk => () => readChunk(client, scope, chunk)));
}

async function readChunk(client: ReceivingDb, scope: CustodyScope, packageIds: string[]) {
  const names = new Map<string, string>();
  let cursor: string | undefined;
  // One wine may be on many receipt lines, so this stops as soon as every wine has a name.
  for (let count = 0; names.size < packageIds.length;) {
    let query = client.from("receipt_lines").select("id,owner_tenant_id,venue_id,received_package_id,identity_snapshot")
      .eq("owner_tenant_id", scope.tenantId).eq("venue_id", scope.venueId).in("received_package_id", packageIds).order("id").range(0, PAGE_ROWS - 1);
    if (cursor) query = query.gt("id", cursor);
    const { data, error } = await query;
    if (error || !Array.isArray(data) || (count += data.length) > TOTAL_ROWS) throw new Error("pos_history_unavailable");
    if (!data.length) break;
    for (const value of data as unknown[]) {
      const row = lineRow.parse(value), wine = row.identity_snapshot;
      if (row.owner_tenant_id !== scope.tenantId || row.venue_id !== scope.venueId || wine.package_id !== row.received_package_id || cursor && row.id <= cursor) throw new Error("pos_history_scope_mismatch");
      cursor = row.id;
      if (!names.has(row.received_package_id)) names.set(row.received_package_id, `${wine.producer_name} · ${wine.wine_name} · ${wine.vintage_year ?? wine.vintage_kind} · ${wine.volume_ml} ml`);
    }
  }
  return [...names].map(([packageId, label]) => ({ packageId, label }));
}
