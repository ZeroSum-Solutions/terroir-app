import {placeNameLength} from "@/domains/custody/place-name";
import { z } from "zod";
import { readDeliveryDates, type StockReceipt } from "./physical-stock-dates";
import type { ReceivingDb } from "./receiving-catalog";
import { custodyId, type CustodyScope } from "@/domains/custody/contract";
import { parsePhysicalBottle } from "@/domains/custody/physical-command";
import { locatedBottleSchema, stockIdentitySchema, stockLotSchema, stockObservationSchema, STOCK_ROW_CAP, StockTooLargeError, type LocatedBottle, type StockLot } from "@/domains/custody/stock-read";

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
  + "receipt:receipts!receipt_lines_receipt_id_owner_tenant_id_venue_id_fkey!inner(id,owner_tenant_id,venue_id,received_at,corrects_receipt_id))))";
const balanceRowSchema = z.object({
  owner_tenant_id: custodyId, lot_id: custodyId, account_id: custodyId, unit_kind: z.literal("package"), quantity: z.number().int().min(0),
  // Monotonic per-balance posting counter: distinguishes a changed-and-reverted balance (ABA).
  posting_version: z.union([z.number().int().positive(), z.string().regex(/^[1-9][0-9]{0,18}$/)]),
  account: z.object({ id: custodyId, owner_tenant_id: custodyId, custody_location_id: custodyId,
    kind: z.enum(["available_sealed", "opened_packages"]), unit_kind: z.literal("package"), active: z.literal(true),
    location: z.object({ id: custodyId, tenant_id: custodyId, venue_id: custodyId, name: placeNameLength, active: z.literal(true) }) }),
  lot: z.object({ id: custodyId, owner_tenant_id: custodyId, package_id: custodyId, package_volume_ml: z.number(),
    disposition: z.object({ id: custodyId, owner_tenant_id: custodyId, receipt_line_id: custodyId,
      line: z.object({ id: custodyId, owner_tenant_id: custodyId, venue_id: custodyId, received_package_id: custodyId,
        package_volume_ml: z.number(), identity_snapshot: z.unknown(), receipt_id: custodyId,
        receipt: z.object({ id: custodyId, owner_tenant_id: custodyId, venue_id: custodyId, received_at: z.string().optional(), corrects_receipt_id: custodyId.nullish() }) }) }) }),
});
type BalanceRow = z.infer<typeof balanceRowSchema>;
function assertBalanceScope(row: BalanceRow, scope: CustodyScope): void {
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
}
function projectSealedBalance({ quantity, posting_version, account: { location }, lot }: BalanceRow, scope: CustodyScope, materialized: ReadonlyMap<string, number>): StockLot {
  const { receipt } = lot.disposition.line;
  const row = projectPhysicalLot({ lot_id: lot.id, owner_tenant_id: scope.tenantId, venue_id: scope.venueId,
    package_count: quantity, package_volume_ml: lot.package_volume_ml, materialized_count: materialized.get(lot.id) ?? 0,
    custody_location_id: location.id, location_label: location.name, identity_snapshot: lot.disposition.line.identity_snapshot,
    received_at: receipt.corrects_receipt_id ? undefined : receipt.received_at }, scope);
  const version = Number(posting_version);
  return Number.isSafeInteger(version) ? { ...row, postingVersion: version } : row;
}
/**
 * Tracked bottles per lot, finished ones included, without reading a row for each finished bottle.
 * At commit the ledger holds a tracked lot's unretired open and closed bottles equal to its
 * `opened_packages` balance (0154), the same fact 0174 counts closed bottles from. So the number is
 * the lot's sealed rows plus that balance. Open rows are a floor: a balance hidden from the caller
 * must not make a lot whose bottles are on screen look as if it was never set up.
 */
function countMaterialized(bottles: readonly LocatedBottle[], opened: readonly BalanceRow[]): Map<string, number> {
  const sum = (entries: [string, number][]) => entries.reduce((counts, [lotId, count]) => counts.set(lotId, (counts.get(lotId) ?? 0) + count), new Map<string, number>());
  const rowsWith = (status: "sealed" | "open") => sum(bottles.filter(row => row.bottle.status === status).map(row => [row.bottle.lotId, 1]));
  const sealed = rowsWith("sealed"), open = rowsWith("open"), balance = sum(opened.map(row => [row.lot_id, row.quantity]));
  return new Map([...sealed.keys(), ...open.keys(), ...balance.keys()].map(lotId =>
    [lotId, (sealed.get(lotId) ?? 0) + Math.max(open.get(lotId) ?? 0, balance.get(lotId) ?? 0)]));
}
/** Existing persisted zero balances are evidence; a missing balance is never synthesized. */
async function readBalances(client: ReceivingDb, scope: CustodyScope, bottles: readonly LocatedBottle[]): Promise<{ lots: StockLot[]; versions: string[]; corrections: Map<string, StockReceipt> }> {
  const sealed: BalanceRow[] = [];
  const opened: BalanceRow[] = [];
  const versions: string[] = [];
  let cursor: [string, string] | undefined;
  for (;;) {
    let query = client.from("stock_balances").select(balanceProjection)
      .eq("owner_tenant_id", scope.tenantId).eq("unit_kind", "package").gte("quantity", 0)
      .eq("account.owner_tenant_id", scope.tenantId).in("account.kind", ["available_sealed", "opened_packages"])
      .eq("account.unit_kind", "package").eq("account.active", true)
      .eq("account.location.tenant_id", scope.tenantId).eq("account.location.venue_id", scope.venueId).eq("account.location.active", true)
      .eq("lot.owner_tenant_id", scope.tenantId).eq("lot.disposition.owner_tenant_id", scope.tenantId)
      .eq("lot.disposition.line.owner_tenant_id", scope.tenantId).eq("lot.disposition.line.venue_id", scope.venueId)
      .eq("lot.disposition.line.receipt.owner_tenant_id", scope.tenantId).eq("lot.disposition.line.receipt.venue_id", scope.venueId)
      .order("lot_id").order("account_id").range(0, 999);
    if (cursor) query = query.or(`lot_id.gt.${cursor[0]},and(lot_id.eq.${cursor[0]},account_id.gt.${cursor[1]})`);
    const { data, error } = await query;
    if (error || !Array.isArray(data)) throw new Error("stock_read_unavailable");
    for (const value of data) {
      const row = balanceRowSchema.parse(value);
      assertBalanceScope(row, scope);
      (row.account.kind === "available_sealed" ? sealed : opened).push(row);
      versions.push(`${row.lot_id}:${row.account_id}:${row.posting_version}`);
    }
    // Known limit: a lot and place that is now empty still has its row, and Count needs it to record a
    // bottle found there. So 10,000 lot and place pairs, empty ones included, is the most this read takes.
    if (sealed.length > STOCK_ROW_CAP || opened.length > STOCK_ROW_CAP) throw new StockTooLargeError();
    // A short page is not an end marker: a hosted row cap below 1000 would truncate silently.
    if (data.length === 0) {
      if (new Set(sealed.map(row => `${row.lot_id}:${row.account.custody_location_id}`)).size !== sealed.length) throw new Error("stock_cursor_invalid");
      const materialized = countMaterialized(bottles, opened);
      const corrections = new Map(sealed.flatMap(({ lot }) => { const { receipt } = lot.disposition.line; return receipt.corrects_receipt_id ? [[lot.id, receipt] as const] : []; }));
      return { lots: sealed.map(row => projectSealedBalance(row, scope, materialized)), versions, corrections };
    }
    const last = balanceRowSchema.parse(data[data.length - 1]);
    const next: [string, string] = [last.lot_id, last.account_id];
    if (cursor && next.join(":") <= cursor.join(":")) throw new Error("stock_cursor_invalid");
    cursor = next;
  }
}

/** The date of a corrected delivery is looked up once, after the repeated reads agreed: a lookup that fails once must not look like changed stock. */
async function withCorrectedDates(client: ReceivingDb, scope: CustodyScope, { lots, corrections }: Awaited<ReturnType<typeof readBalances>>): Promise<StockLot[]> {
  const dates = await readDeliveryDates(client, scope, [...new Map([...corrections.values()].map(receipt => [receipt.id, receipt])).values()]);
  return lots.map(lot => {
    const correction = corrections.get(lot.lotId), date = stockLotSchema.shape.receivedAt.safeParse(correction && dates.get(correction.id));
    return date.success && date.data ? { ...lot, receivedAt: date.data } : lot;
  });
}

/**
 * Sealed and open bottles only. Finished bottles never leave the view, so reading them too would in
 * time push every venue past the cap. Stable cursor pages; reads never materialize bottles or invoke a writer.
 */
async function readLiveBottles(client: ReceivingDb, scope: CustodyScope): Promise<unknown[]> {
  const rows: unknown[] = [];
  let cursor: string | undefined;
  for (;;) {
    let query = client.from("pilot_stock_bottles").select(BOTTLE_COLUMNS).eq("owner_tenant_id", scope.tenantId)
      .eq("venue_id", scope.venueId).in("status", ["sealed", "open"]).order("bottle_id").range(0, 999);
    if (cursor) query = query.gt("bottle_id", cursor);
    const { data, error } = await query;
    if (error || !Array.isArray(data)) throw new Error("stock_read_unavailable");
    rows.push(...data);
    if (rows.length > STOCK_ROW_CAP) throw new StockTooLargeError();
    if (data.length === 0) return rows;
    const next = custodyId.parse(z.record(z.string(), z.unknown()).parse(data[data.length - 1]).bottle_id);
    if (cursor && next <= cursor) throw new Error("stock_cursor_invalid");
    cursor = next;
  }
}
/** The finished bottles a screen still refers to, by id. An id that is live, retired or out of scope has no row here. */
async function readFinishedBottles(client: ReceivingDb, scope: CustodyScope, ids: readonly string[]): Promise<unknown[]> {
  if (ids.length === 0) return [];
  const { data, error } = await client.from("pilot_stock_bottles").select(BOTTLE_COLUMNS).eq("owner_tenant_id", scope.tenantId)
    .eq("venue_id", scope.venueId).eq("status", "closed").in("bottle_id", [...ids]).order("bottle_id");
  if (error || !Array.isArray(data)) throw new Error("stock_read_unavailable");
  return data;
}
const BOTTLE_COLUMNS = "bottle_id,owner_tenant_id,venue_id,lot_id,wine_id,package_id,captured_capacity_ml,remaining_ml,state_version,status,custody_location_id,location_label,identity_snapshot";
const fingerprint = (rows: unknown[]) => JSON.stringify(rows.map((row) => JSON.stringify(row)).sort());
/**
 * Live bottles and package balances are separate multi-page queries. Both are read twice
 * (bottles, balances, bottles, balances); the pair is accepted only when each read matches its
 * repeat. Otherwise it is discarded, retried once, then reported unavailable rather than
 * returned as a mixed snapshot. The result stays labelled "multiquery": a change that reverts
 * to identical rows between the repeated reads is visible for balances only through posting_version; bottle rows rely on their monotonic state_version.
 * A bottle finished between the reads leaves the live rows, so it is caught the same way. `finishedIds`
 * adds those finished bottles to `bottles`; every other finished bottle is only counted.
 */
export async function readPhysicalStock(client: ReceivingDb, scope: CustodyScope, now: () => Date = () => new Date(), finishedIds: readonly string[] = []) {
  const readBottles = async () => [...await readLiveBottles(client, scope), ...await readFinishedBottles(client, scope, finishedIds)];
  for (let attempt = 0; attempt < 2; attempt++) {
    const startedAt = now().toISOString();
    const before = await readBottles();
    const bottles = before.map((row) => projectPhysicalStockRow(row, scope));
    const first = await readBalances(client, scope, bottles);
    const after = await readBottles();
    if (fingerprint(before) !== fingerprint(after)) continue;
    const repeatedLots = await readBalances(client, scope, bottles);
    if (fingerprint(first.lots) === fingerprint(repeatedLots.lots) && fingerprint(first.versions) === fingerprint(repeatedLots.versions)) {
      const observation = stockObservationSchema.parse({ startedAt, completedAt: now().toISOString(), consistency: "multiquery" });
      return { bottles, lots: await withCorrectedDates(client, scope, first), observation };
    }
  }
  throw new Error("stock_read_inconsistent");
}
