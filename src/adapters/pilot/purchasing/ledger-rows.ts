import { z } from "zod";

import type { HistoryCost, HistoryEvent, HistoryLot } from "@/domains/analytics/market/history";
import { custodyId, wholeMl, type CustodyScope } from "@/domains/custody/contract";
import type { ReceivingDb } from "../receiving-catalog";
import { PurchasingReadError, readEveryPage, venueRows, type VenueRelation } from "./pages";

/** A 90 day window of a busy venue: about 200 pours, wastes, undos and count lines a day. */
export const MAX_EVENTS = 20_000;
/** Lots, reversals and costs: the bound the other venue readers keep. */
export const MAX_RECEIPT_ROWS = 10_000;

const instant = z.string().refine((value) => Number.isFinite(Date.parse(value)));
const bottleState = z.object({ remainingMl: wholeMl });
const sealedState = z.object({ packageCount: wholeMl });

const EVENT_COLUMNS = "id,owner_tenant_id,venue_id,lot_id,event_kind,before_state,after_state,occurred_at,reverses_event_id";
/** Opening, closing and moving a bottle use no wine, so they are not read. Moves are counted, see `moveRows`. */
const EVENT_KINDS = ["pour", "waste", "write_off", "undo", "count", "sealed_count"] as const;
const eventRowSchema = z.object({
  id: custodyId, owner_tenant_id: custodyId, venue_id: custodyId, lot_id: custodyId, event_kind: z.enum(EVENT_KINDS),
  before_state: z.unknown(), after_state: z.unknown(), occurred_at: instant, reverses_event_id: custodyId.nullable(),
});

function toEvent(row: z.infer<typeof eventRowSchema>): HistoryEvent {
  const base = { id: row.id, lotId: row.lot_id, occurredAt: row.occurred_at };
  if (row.event_kind === "sealed_count") {
    const before = sealedState.safeParse(row.before_state), after = sealedState.safeParse(row.after_state);
    if (!before.success || !after.success) throw new PurchasingReadError("read_unavailable");
    return { ...base, kind: row.event_kind, beforePackages: before.data.packageCount, afterPackages: after.data.packageCount };
  }
  const before = bottleState.safeParse(row.before_state), after = bottleState.safeParse(row.after_state);
  if (!before.success || !after.success) throw new PurchasingReadError("read_unavailable");
  // A write-off is waste of all that was left in the bottle.
  return { ...base, kind: row.event_kind === "write_off" ? "waste" : row.event_kind, beforeMl: before.data.remainingMl, afterMl: after.data.remainingMl,
    reversesEventId: row.reverses_event_id };
}

export const EVENTS_TABLE = "physical_stock_events";
export const eventRows = (scope: CustodyScope, windowStart: string): VenueRelation => ({
  table: EVENTS_TABLE, columns: EVENT_COLUMNS,
  narrow: (query) => venueRows(scope).narrow(query).in("event_kind", [...EVENT_KINDS]).gte("occurred_at", windowStart),
});

/** Bottles moved since the window start. Only counted: a move changes no figure, but it can hide a bottle between two stock reads. */
export const moveRows = (scope: CustodyScope, windowStart: string): VenueRelation => ({
  table: EVENTS_TABLE, columns: "id",
  narrow: (query) => venueRows(scope).narrow(query).eq("event_kind", "move").gte("occurred_at", windowStart),
});

/**
 * Service and count events from the window start on. There is no upper bound:
 * an undo is always recorded after its pour, so every undo that touches this
 * window is in this one read.
 */
export async function readEvents(client: ReceivingDb, scope: CustodyScope, windowStart: string): Promise<HistoryEvent[]> {
  const rows = await readEveryPage({ client, ...eventRows(scope, windowStart), schema: eventRowSchema, maxRows: MAX_EVENTS,
    inScope: venueRows(scope).inScope });
  return rows.map(toEvent);
}

const LOT_COLUMNS = "id,owner_tenant_id,package_id,package_volume_ml,origin_disposition_id,"
  + "disposition:receipt_line_dispositions!stock_lots_origin_disposition_id_owner_tenant_id_fkey!inner(id,owner_tenant_id,receipt_line_id,"
  + "line:receipt_lines!receipt_line_dispositions_receipt_line_id_owner_tenant_id_fkey!inner(id,owner_tenant_id,venue_id,received_package_id,identity_snapshot,receipt_id,"
  + "receipt:receipts!receipt_lines_receipt_id_owner_tenant_id_venue_id_fkey!inner(id,owner_tenant_id,venue_id,received_at,corrects_receipt_id)))";
const lotRowSchema = z.object({
  id: custodyId, owner_tenant_id: custodyId, package_id: custodyId, package_volume_ml: wholeMl.min(1), origin_disposition_id: custodyId,
  disposition: z.object({ id: custodyId, owner_tenant_id: custodyId, receipt_line_id: custodyId,
    line: z.object({ id: custodyId, owner_tenant_id: custodyId, venue_id: custodyId, received_package_id: custodyId, receipt_id: custodyId,
      identity_snapshot: z.object({ wine_id: custodyId, package_id: custodyId, producer_name: z.string(), wine_name: z.string(),
        vintage_kind: z.enum(["unknown", "non_vintage", "year"]), vintage_year: z.number().int().nullable() }),
      receipt: z.object({ id: custodyId, owner_tenant_id: custodyId, venue_id: custodyId, received_at: instant,
        corrects_receipt_id: custodyId.nullable() }) }) }),
});
type LotRow = z.infer<typeof lotRowSchema>;

function lotInScope(row: LotRow, scope: CustodyScope): boolean {
  const { disposition } = row, { line } = disposition, { receipt } = line;
  return [row, disposition, line, receipt].every((part) => part.owner_tenant_id === scope.tenantId)
    && line.venue_id === scope.venueId && receipt.venue_id === scope.venueId
    && row.origin_disposition_id === disposition.id && disposition.receipt_line_id === line.id && line.receipt_id === receipt.id
    && row.package_id === line.received_package_id && line.identity_snapshot.package_id === row.package_id;
}

export const lotRows = (scope: CustodyScope): VenueRelation => ({
  table: "stock_lots", columns: LOT_COLUMNS,
  narrow: (query) => query.eq("owner_tenant_id", scope.tenantId)
    .eq("disposition.owner_tenant_id", scope.tenantId)
    .eq("disposition.line.owner_tenant_id", scope.tenantId).eq("disposition.line.venue_id", scope.venueId)
    .eq("disposition.line.receipt.owner_tenant_id", scope.tenantId).eq("disposition.line.receipt.venue_id", scope.venueId),
});

/** Every lot the venue ever received, finished and reversed ones included, with the receipt it came from. */
export async function readLots(client: ReceivingDb, scope: CustodyScope): Promise<HistoryLot[]> {
  const rows = await readEveryPage({ client, ...lotRows(scope), schema: lotRowSchema, maxRows: MAX_RECEIPT_ROWS,
    inScope: (row) => lotInScope(row, scope) });
  return rows.map((row) => {
    const { line } = row.disposition, wine = line.identity_snapshot;
    return { lotId: row.id, packageId: row.package_id, packageVolumeMl: row.package_volume_ml, receiptId: line.receipt_id,
      receiptLineId: line.id, receivedAt: line.receipt.received_at, correctsReceiptId: line.receipt.corrects_receipt_id,
      identity: { wineId: wine.wine_id, producerName: wine.producer_name, wineName: wine.wine_name,
        vintageKind: wine.vintage_kind, vintageYear: wine.vintage_year } };
  });
}

const reversalRowSchema = z.object({ id: custodyId, owner_tenant_id: custodyId, venue_id: custodyId, receipt_id: custodyId,
  kind: z.literal("reverse") });

export const reversalRows = (scope: CustodyScope): VenueRelation => ({
  table: "stock_movements", columns: "id,owner_tenant_id,venue_id,receipt_id,kind",
  narrow: (query) => venueRows(scope).narrow(query).eq("kind", "reverse"),
});

/** Receipts taken back, by a reversal or by a replacement. */
export async function readReversedReceipts(client: ReceivingDb, scope: CustodyScope): Promise<string[]> {
  const rows = await readEveryPage({ client, ...reversalRows(scope), schema: reversalRowSchema, maxRows: MAX_RECEIPT_ROWS,
    inScope: venueRows(scope).inScope });
  return rows.map((row) => row.receipt_id);
}

const BIGINT_MAX = BigInt("9223372036854775807");
const costRowSchema = z.object({
  id: custodyId, owner_tenant_id: custodyId, venue_id: custodyId, receipt_id: custodyId, receipt_line_id: custodyId,
  component_kind: z.literal("product"), basis: z.literal("per_package"), normalization_status: z.literal("normalized"),
  amount_minor: z.string().refine((value) => /^(0|[1-9][0-9]{0,18})$/.test(value) && BigInt(value) <= BIGINT_MAX),
  currency: z.string().regex(/^[A-Z]{3}$/),
});

export const costRows = (scope: CustodyScope): VenueRelation => ({
  table: "stock_receipt_costs",
  columns: "id,owner_tenant_id,venue_id,receipt_id,receipt_line_id,component_kind,amount_minor::text,currency,basis,normalization_status",
  narrow: (query) => venueRows(scope).narrow(query).eq("component_kind", "product").eq("basis", "per_package")
    .eq("normalization_status", "normalized"),
});

/**
 * Normalized product costs per package. Call only for a caller who may see
 * cost; row security on the view decides again. The amount is a bigint, so it
 * is cast to text in the select to arrive intact.
 */
export async function readCosts(client: ReceivingDb, scope: CustodyScope): Promise<HistoryCost[]> {
  const rows = await readEveryPage({ client, ...costRows(scope), schema: costRowSchema, maxRows: MAX_RECEIPT_ROWS,
    inScope: venueRows(scope).inScope });
  return rows.map((row) => ({ receiptId: row.receipt_id, receiptLineId: row.receipt_line_id,
    amountMinor: row.amount_minor, currency: row.currency }));
}
