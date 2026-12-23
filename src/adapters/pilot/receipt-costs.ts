import { z } from "zod";
import { receiptCostSchema } from "@/domains/pilot/receiving/cost";
import type { ReceiptHistoryRow } from "@/domains/pilot/receiving/history";
import type { ReceiptCostView } from "@/domains/pilot/receiving/history-page";
import { receivingId } from "@/domains/pilot/receiving/review-draft";
import type { PilotScope } from "@/domains/pilot/receiving";
import { ReceivingAdapterError, type ReceivingDb } from "./receiving-catalog";

/** `amount_minor` is a bigint: read as text, an amount past the safe-integer range keeps every digit. */
const columns = "id,owner_tenant_id,venue_id,receipt_id,component_kind,amount_minor::text,currency,basis,normalization_status";
const rowSchema = z.object({ id: receivingId, owner_tenant_id: receivingId, venue_id: receivingId, receipt_id: receivingId, component_kind: z.string(),
  amount_minor: z.string().nullable(), currency: z.string(), basis: z.string(), normalization_status: z.string() });

const grantSchema = z.object({ scope_kind: z.string(), venue_id: z.string().nullable() });

/**
 * Whether this person may see costs at this venue, by the rule the database
 * applies to the cost rows (`scope_capability` 'catalog_cost', 0152): ONE live
 * grant that covers the venue must carry both the catalog and the cost right.
 * A looser answer here would tell someone that costs exist. Row security keeps
 * `scope_grants` to the caller's own.
 */
export async function maySeeReceiptCosts(client: ReceivingDb, scope: PilotScope): Promise<boolean> {
  const { data, error } = await client.from("scope_grants").select("scope_kind,venue_id")
    .eq("tenant_id", scope.businessId).eq("tenant_kind", "business").is("revoked_at", null)
    .eq("can_view_catalog", true).eq("view_cost", true);
  if (error || !Array.isArray(data)) throw new ReceivingAdapterError("scope_grants_unavailable", { cause: error });
  return z.array(grantSchema).parse(data)
    .some((grant) => grant.scope_kind === "business_all" || (grant.scope_kind === "venue" && grant.venue_id === scope.venueId));
}

/**
 * The recorded costs of receipts already on a page, from `stock_receipt_costs`
 * on the caller's own client: the view's row security decides what comes back.
 * Call it only when `maySeeReceiptCosts` says so.
 *
 * Only a plain price per package on a one-wine receipt is given as an amount.
 * Anything else recorded is reported as present without one, never dropped and
 * never added up.
 */
export async function readReceiptCosts(client: ReceivingDb, scope: PilotScope, rows: readonly ReceiptHistoryRow[]): Promise<ReceiptCostView[]> {
  const wines = new Map<string, number>();
  for (const row of rows) wines.set(row.receiptId, (wines.get(row.receiptId) ?? 0) + 1);
  if (!wines.size) return [];
  const costs: ReceiptCostView[] = [], seen = new Set<string>();
  for (;;) {
    const { data, error } = await client.from("stock_receipt_costs").select(columns)
      .eq("owner_tenant_id", scope.businessId).eq("venue_id", scope.venueId).in("receipt_id", [...wines.keys()])
      .order("receipt_id").order("id").range(seen.size, seen.size + 999);
    if (error) throw new ReceivingAdapterError("receipt_costs_unavailable", { cause: error });
    // No list at all is a failed read, never "no cost recorded".
    if (!Array.isArray(data)) throw new ReceivingAdapterError("receipt_costs_unavailable");
    const page = z.array(rowSchema).parse(data);
    if (!page.length) return costs;
    for (const row of page) {
      if (row.owner_tenant_id !== scope.businessId || row.venue_id !== scope.venueId || !wines.has(row.receipt_id) || seen.has(row.id)) {
        throw new ReceivingAdapterError("receipt_costs_scope_or_duplicate");
      }
      seen.add(row.id);
      const plain = row.component_kind === "product" && row.basis === "per_package" && row.normalization_status === "normalized" && wines.get(row.receipt_id) === 1
        ? receiptCostSchema.safeParse({ costMinor: row.amount_minor, currency: row.currency, basis: "per_package" }) : null;
      costs.push({ receiptId: row.receipt_id, cost: plain?.success ? plain.data : null });
    }
  }
}
