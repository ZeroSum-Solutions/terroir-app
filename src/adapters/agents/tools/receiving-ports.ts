import { z } from "zod";

import type { CatalogReadPort, ReceiptCostPort, ReceivingReadPort } from "@/domains/agents/tools";
import { readApprovedCatalog, type ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { readReceiptHistory } from "@/adapters/pilot/receiving-history";
import { pilotScope } from "./stock-ports";

/** Receipts over the existing `readReceiptHistory` (the whole venue, bounded at 5,000 lines by that reader). */
export function createReceivingReadPort(client: ReceivingDb, now: () => Date): ReceivingReadPort {
  return {
    async readReceiptLines(scope) {
      const rows = await readReceiptHistory(client, pilotScope(scope));
      return {
        observedAt: now().toISOString(),
        rows: rows.map((row) => ({
          businessId: row.businessId, venueId: row.venueId, receiptId: row.receiptId, packageId: row.packageId,
          sourceRef: row.sourceRef, receivedAt: row.receivedAt, correctsReceiptId: row.correctsReceiptId,
          packageCount: row.packageCount, volumeMl: row.packageVolumeMl, producerName: row.producerName,
          wineName: row.wineName, vintageKind: row.vintageKind, vintageYear: row.vintageYear,
          reversed: row.reversed, reversedAt: row.reversedAt,
        })),
      };
    },
  };
}

/** Approvals for one package, over the existing `readApprovedCatalog` with its package filter. */
export function createCatalogReadPort(client: ReceivingDb): CatalogReadPort {
  return {
    async readPackage(scope, packageId) {
      const rows = await readApprovedCatalog(client, pilotScope(scope), packageId);
      return rows.map((row) => ({
        businessId: row.businessId, venueId: row.venueId, approvalId: row.approvalId, packageId: row.packageId,
        packageKind: row.packageKind, countryCode: row.countryCode, wineId: row.wineId, producerName: row.producerName,
        wineName: row.wineName, vintageKind: row.vintageKind, vintageYear: row.vintageYear, volumeMl: row.volumeMl,
      }));
    },
  };
}

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i).transform((value) => value.toLowerCase());
const COST_COLUMNS = "id,owner_tenant_id,venue_id,receipt_id,receipt_line_id,component_kind,amount_minor,currency,basis,normalization_status,recorded_at";
const costRowSchema = z.object({
  id: uuid, owner_tenant_id: uuid, venue_id: uuid, receipt_id: uuid, receipt_line_id: uuid.nullable(),
  component_kind: z.enum(["product", "tax", "freight", "discount", "deposit", "duty", "other"]),
  amount_minor: z.union([z.number().int().refine(Number.isSafeInteger), z.string().regex(/^-?[0-9]{1,19}$/)]).nullable(),
  currency: z.string().regex(/^[A-Z]{3}$/),
  basis: z.enum(["per_package", "line_total", "document_total"]),
  normalization_status: z.enum(["normalized", "unresolved"]),
  recorded_at: z.string().datetime({ offset: true }),
});

export class ReceiptCostUnavailable extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "ReceiptCostUnavailable";
  }
}

/**
 * Money components of the receipts a tool already shows: ONE bounded query
 * (`limit + 1` rows) over `stock_receipt_costs`, keyed by those receipt ids.
 * The domain calls it only when the context says cost is visible; RLS on the
 * view still decides what the caller can read. An unresolved amount is
 * reported as null, never as zero.
 */
export function createReceiptCostPort(client: ReceivingDb): ReceiptCostPort {
  return {
    async readCosts(scope, receiptIds, limit) {
      const ids = [...new Set(receiptIds.map((id) => uuid.parse(id)))];
      if (ids.length === 0) return { rows: [], truncated: false };
      const { data, error } = await client.from("stock_receipt_costs").select(COST_COLUMNS)
        .eq("owner_tenant_id", scope.businessId).eq("venue_id", scope.venueId).in("receipt_id", ids)
        .order("receipt_id").order("id").limit(limit + 1);
      if (error) throw new ReceiptCostUnavailable("receipt_cost_unavailable");
      const parsed = z.array(costRowSchema).safeParse(data ?? []);
      if (!parsed.success) throw new ReceiptCostUnavailable("receipt_cost_unreadable");
      const wanted = new Set(ids);
      if (parsed.data.some((row) => !wanted.has(row.receipt_id))) throw new ReceiptCostUnavailable("receipt_cost_scope_mismatch");
      const rows = parsed.data.slice(0, limit).map((row) => ({
        businessId: row.owner_tenant_id, venueId: row.venue_id, costId: row.id, receiptId: row.receipt_id,
        receiptLineId: row.receipt_line_id, component: row.component_kind, basis: row.basis, currency: row.currency,
        amountMinor: row.normalization_status === "normalized" && row.amount_minor !== null ? String(row.amount_minor) : null,
        recordedAt: row.recorded_at,
      }));
      return { rows, truncated: parsed.data.length > limit };
    },
  };
}
