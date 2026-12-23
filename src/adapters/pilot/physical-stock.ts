import {placeNameLength} from "@/domains/custody/place-name";
import { z } from "zod";
import type { ReceivingDb } from "./receiving-catalog";
import { custodyId, type CustodyScope } from "@/domains/custody/contract";
import { parsePhysicalBottle } from "@/domains/custody/physical-command";
import { locatedBottleSchema, stockIdentitySchema, stockLotSchema, stockObservationSchema, type LocatedBottle, type StockLot } from "@/domains/custody/stock-read";

const identitySnapshotSchema = z.object({
  wine_id: custodyId, package_id: custodyId, producer_name: z.string(), wine_name: z.string(),
  vintage_kind: z.enum(["unknown", "non_vintage", "year"]), vintage_year: z.number().int().nullable(), volume_ml: z.number().int(),
});
export function stockIdentityFromSnapshot(value: unknown) {
  const row = identitySnapshotSchema.parse(value);
  return stockIdentitySchema.parse({ wineId: row.wine_id, packageId: row.package_id,
    producerName: row.producer_name, wineName: row.wine_name, vintageKind: row.vintage_kind,
    vintageYear: row.vintage_year, volumeMl: row.volume_ml });
}
const bottleRowSchema = z.object({
  bottle_id: custodyId, owner_tenant_id: custodyId, venue_id: custodyId, lot_id: custodyId,
  wine_id: custodyId, package_id: custodyId, captured_capacity_ml: z.number(), remaining_ml: z.number(),
  state_version: z.number(), status: z.enum(["sealed", "open", "closed"]),
  custody_location_id: custodyId, location_label: placeNameLength, identity_snapshot: z.unknown(),
});
const lotRowSchema = z.object({
  lot_id: custodyId, owner_tenant_id: custodyId, venue_id: custodyId, package_count: z.number(),
  package_volume_ml: z.number(), materialized_count: z.number(), custody_location_id: custodyId,
  location_label: placeNameLength, identity_snapshot: z.unknown(), received_at: z.string().optional(),
});
export function projectPhysicalStockRow(value: unknown, scope: CustodyScope): LocatedBottle {
  const row = bottleRowSchema.parse(value);
  if (row.owner_tenant_id !== scope.tenantId || row.venue_id !== scope.venueId) throw new Error("stock_scope_mismatch");
  const wine = stockIdentityFromSnapshot(row.identity_snapshot);
  if (wine.packageId !== row.package_id) throw new Error("stock_identity_mismatch");
  return locatedBottleSchema.parse({
    bottle: parsePhysicalBottle({ tenantId: row.owner_tenant_id, venueId: row.venue_id,
      bottleId: row.bottle_id, lotId: row.lot_id, wineId: row.wine_id,
      capturedCapacityMl: row.captured_capacity_ml, remainingMl: row.remaining_ml,
      stateVersion: row.state_version, status: row.status }),
    custodyLocationId: row.custody_location_id, locationLabel: row.location_label, identity: wine,
  });
}
export function projectPhysicalLot(value: unknown, scope: CustodyScope): StockLot {
  const row = lotRowSchema.parse(value);
  if (row.owner_tenant_id !== scope.tenantId || row.venue_id !== scope.venueId) throw new Error("stock_scope_mismatch");
  return stockLotSchema.parse({ lotId: row.lot_id, tenantId: row.owner_tenant_id, venueId: row.venue_id,
    custodyLocationId: row.custody_location_id, locationLabel: row.location_label,
    packageCount: row.package_count, packageVolumeMl: row.package_volume_ml,
    materializedCount: row.materialized_count, identity: stockIdentityFromSnapshot(row.identity_snapshot),
    // Only the order of deliveries rests on this date: one that can't be read is left out, not a reason to lose the stock.
    ...(stockLotSchema.shape.receivedAt.safeParse(row.received_at).success && row.received_at ? { receivedAt: row.received_at } : {}) });
}
const balanceProjection = "owner_tenant_id,lot_id,account_id,unit_kind,quantity,posting_version,"
  + "account:stock_accounts!inner(id,owner_tenant_id,custody_location_id,kind,unit_kind,active,"
  + "location:custody_locations!inner(id,tenant_id,venue_id,name,active)),"
  + "lot:stock_lots!inner(id,owner_tenant_id,package_id,package_volume_ml,"
  + "disposition:receipt_line_dispositions!inner(id,owner_tenant_id,receipt_line_id,"
  + "line:receipt_lines!inner(id,owner_tenant_id,venue_id,received_package_id,package_volume_ml,identity_snapshot,receipt_id,"
  + "receipt:receipts!receipt_lines_receipt_id_owner_tenant_id_venue_id_fkey!inner(id,owner_tenant_id,venue_id,received_at))))";
const balanceRowSchema = z.object({
  owner_tenant_id: custodyId, lot_id: custodyId, account_id: custodyId, unit_kind: z.literal("package"), quantity: z.number().int().min(0),
  // Monotonic per-balance posting counter: distinguishes a changed-and-reverted balance (ABA).
  posting_version: z.union([z.number().int().positive(), z.string().regex(/^[1-9][0-9]{0,18}$/)]),
  account: z.object({ id: custodyId, owner_tenant_id: custodyId, custody_location_id: custodyId,
    kind: z.literal("available_sealed"), unit_kind: z.literal("package"), active: z.literal(true),
    location: z.object({ id: custodyId, tenant_id: custodyId, venue_id: custodyId, name: placeNameLength, active: z.literal(true) }) }),
  lot: z.object({ id: custodyId, owner_tenant_id: custodyId, package_id: custodyId, package_volume_ml: z.number(),
    disposition: z.object({ id: custodyId, owner_tenant_id: custodyId, receipt_line_id: custodyId,
      line: z.object({ id: custodyId, owner_tenant_id: custodyId, venue_id: custodyId, received_package_id: custodyId,
        package_volume_ml: z.number(), identity_snapshot: z.unknown(), receipt_id: custodyId,
        receipt: z.object({ id: custodyId, owner_tenant_id: custodyId, venue_id: custodyId, received_at: z.string().optional() }) }) }) }),
});
function projectSealedBalance(value: unknown, scope: CustodyScope, materialized: ReadonlyMap<string, number>): StockLot {
  const row = balanceRowSchema.parse(value);
  const { account, lot } = row;
  const { location } = account;
  const { disposition } = lot;
  const { line } = disposition;
  if ([row.owner_tenant_id, account.owner_tenant_id, location.tenant_id, lot.owner_tenant_id,
    disposition.owner_tenant_id, line.owner_tenant_id, line.receipt.owner_tenant_id].some(id => id !== scope.tenantId)
    || [location.venue_id, line.venue_id, line.receipt.venue_id].some(id => id !== scope.venueId)
    || row.account_id !== account.id || account.custody_location_id !== location.id || row.lot_id !== lot.id
    || disposition.receipt_line_id !== line.id || line.receipt_id !== line.receipt.id
    || lot.package_id !== line.received_package_id || lot.package_volume_ml !== line.package_volume_ml
    || stockIdentityFromSnapshot(line.identity_snapshot).packageId !== lot.package_id) throw new Error("stock_scope_mismatch");
  return projectPhysicalLot({ lot_id: lot.id, owner_tenant_id: scope.tenantId, venue_id: scope.venueId,
    package_count: row.quantity, package_volume_ml: lot.package_volume_ml, materialized_count: materialized.get(lot.id) ?? 0,
    custody_location_id: location.id, location_label: location.name, identity_snapshot: line.identity_snapshot, received_at: line.receipt.received_at }, scope);
}
/** Existing persisted zero balances are evidence; a missing balance is never synthesized. */
async function readSealedBalances(client: ReceivingDb, scope: CustodyScope, materialized: ReadonlyMap<string, number>): Promise<{ lots: StockLot[]; versions: string[] }> {
  const rows: StockLot[] = [];
  const versions: string[] = [];
  let cursor: [string, string] | undefined;
  for (;;) {
    let query = client.from("stock_balances").select(balanceProjection)
      .eq("owner_tenant_id", scope.tenantId).eq("unit_kind", "package").gte("quantity", 0)
      .eq("account.owner_tenant_id", scope.tenantId).eq("account.kind", "available_sealed")
      .eq("account.unit_kind", "package").eq("account.active", true)
      .eq("account.location.tenant_id", scope.tenantId).eq("account.location.venue_id", scope.venueId).eq("account.location.active", true)
      .eq("lot.owner_tenant_id", scope.tenantId).eq("lot.disposition.owner_tenant_id", scope.tenantId)
      .eq("lot.disposition.line.owner_tenant_id", scope.tenantId).eq("lot.disposition.line.venue_id", scope.venueId)
      .eq("lot.disposition.line.receipt.owner_tenant_id", scope.tenantId).eq("lot.disposition.line.receipt.venue_id", scope.venueId)
      .order("lot_id").order("account_id").range(0, 999);
    if (cursor) query = query.or(`lot_id.gt.${cursor[0]},and(lot_id.eq.${cursor[0]},account_id.gt.${cursor[1]})`);
    const { data, error } = await query;
    if (error || !Array.isArray(data)) throw new Error("stock_read_unavailable");
    if (rows.length + data.length > 10_000) throw new Error("stock_projection_too_large");
    rows.push(...data.map(row => projectSealedBalance(row, scope, materialized)));
    for (const value of data) { const parsed = balanceRowSchema.parse(value); versions.push(`${parsed.lot_id}:${parsed.account_id}:${parsed.posting_version}`); }
    // A short page is not an end marker: a hosted row cap below 1000 would truncate silently.
    if (data.length === 0) {
      if (new Set(rows.map(row => `${row.lotId}:${row.custodyLocationId}`)).size !== rows.length) throw new Error("stock_cursor_invalid");
      return { lots: rows, versions };
    }
    const last = balanceRowSchema.parse(data[data.length - 1]);
    const next: [string, string] = [last.lot_id, last.account_id];
    if (cursor && next.join(":") <= cursor.join(":")) throw new Error("stock_cursor_invalid");
    cursor = next;
  }
}

/** Stable cursor pages; reads never materialize bottles or invoke a writer. */
async function readPages(client: ReceivingDb, table: string, columns: string, key: string, scope: CustodyScope, secondaryKey?: string): Promise<unknown[]> {
  const rows: unknown[] = [];
  let cursor: string[] | undefined;
  for (;;) {
    let query = client.from(table).select(columns).eq("owner_tenant_id", scope.tenantId)
      .eq("venue_id", scope.venueId).order(key);
    if (secondaryKey) query = query.order(secondaryKey);
    query = query.range(0, 999);
    if (cursor) {
      // Keys are fixed by callers; UUID cursor values are validated before reaching this filter.
      query = secondaryKey
        ? query.or(`${key}.gt.${cursor[0]},and(${key}.eq.${cursor[0]},${secondaryKey}.gt.${cursor[1]})`)
        : query.gt(key, cursor[0]);
    }
    const { data, error } = await query;
    if (error || !Array.isArray(data)) throw new Error("stock_read_unavailable");
    rows.push(...data);
    if (rows.length > 10_000) throw new Error("stock_projection_too_large");
    if (data.length === 0) return rows;
    const last = z.record(z.string(), z.unknown()).parse(data[data.length - 1]);
    const next = [custodyId.parse(last[key]), ...(secondaryKey ? [custodyId.parse(last[secondaryKey])] : [])];
    if (cursor && next.join(":") <= cursor.join(":")) throw new Error("stock_cursor_invalid");
    cursor = next;
  }
}
const BOTTLE_COLUMNS = "bottle_id,owner_tenant_id,venue_id,lot_id,wine_id,package_id,captured_capacity_ml,remaining_ml,state_version,status,custody_location_id,location_label,identity_snapshot";
const fingerprint = (rows: unknown[]) => JSON.stringify(rows.map((row) => JSON.stringify(row)).sort());
/**
 * Bottles and sealed balances are separate multi-page queries. Both are read twice
 * (bottles, balances, bottles, balances); the pair is accepted only when each read matches its
 * repeat. Otherwise it is discarded, retried once, then reported unavailable rather than
 * returned as a mixed snapshot. The result stays labelled "multiquery": a change that reverts
 * to identical rows between the repeated reads is visible for balances only through posting_version; bottle rows rely on their monotonic state_version.
 */
export async function readPhysicalStock(client: ReceivingDb, scope: CustodyScope, now: () => Date = () => new Date()) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const startedAt = now().toISOString();
    const before = await readPages(client, "pilot_stock_bottles", BOTTLE_COLUMNS, "bottle_id", scope);
    const bottles = before.map((row) => projectPhysicalStockRow(row, scope));
    const materialized = new Map<string, number>();
    for (const row of bottles) materialized.set(row.bottle.lotId, (materialized.get(row.bottle.lotId) ?? 0) + 1);
    const first = await readSealedBalances(client, scope, materialized);
    const after = await readPages(client, "pilot_stock_bottles", BOTTLE_COLUMNS, "bottle_id", scope);
    if (fingerprint(before) !== fingerprint(after)) continue;
    const repeatedLots = await readSealedBalances(client, scope, materialized);
    if (fingerprint(first.lots) === fingerprint(repeatedLots.lots) && fingerprint(first.versions) === fingerprint(repeatedLots.versions)) {
      return { bottles, lots: first.lots, observation: stockObservationSchema.parse({ startedAt, completedAt: now().toISOString(), consistency: "multiquery" }) };
    }
  }
  throw new Error("stock_read_inconsistent");
}
