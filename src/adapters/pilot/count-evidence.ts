import { z } from "zod";
import { custodyId, type CustodyScope } from "@/domains/custody/contract";
import type { LocatedBottle, StockLot } from "@/domains/custody/stock-read";
import { countRows, readEveryPage, venueRows } from "./purchasing/pages";
import type { ReceivingDb } from "./receiving-catalog";

/** Ids named in one request. A longer list would make a long request line, so more ids take more requests. */
const IDS_PER_READ = 50;
const MAX_ROWS = 10_000;
const scoped = { owner_tenant_id: custodyId, venue_id: custodyId };
const retiredSchema = z.object({ id: custodyId, ...scoped, lot_id: custodyId });
const reversalSchema = z.object({ id: custodyId, ...scoped, receipt_id: custodyId });
const originSchema = z.object({ id: custodyId, owner_tenant_id: custodyId,
  disposition: z.object({ line: z.object({ venue_id: custodyId, receipt_id: custodyId }) }) });

async function inChunks<T>(ids: readonly string[], read: (chunk: string[]) => Promise<T[]>): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; from < ids.length; from += IDS_PER_READ) rows.push(...await read(ids.slice(from, from + IDS_PER_READ)));
  return rows;
}

/**
 * Deliveries that were set up once and are now counted down to nothing. Their bottles were retired by a count, so no
 * live bottle says they were set up, but the database still accepts a count of them. Taking a receipt back retires its
 * bottles too: that delivery is no longer the venue's, so it is left out.
 */
async function readEmptiedLots(client: ReceivingDb, scope: CustodyScope, lots: readonly StockLot[]): Promise<Set<string>> {
  const holding = new Set(lots.filter(lot => lot.materializedCount > 0 || lot.packageCount > 0).map(lot => lot.lotId));
  const empty = [...new Set(lots.map(lot => lot.lotId))].filter(lotId => !holding.has(lotId));
  if (empty.length === 0) return new Set();
  const venue = venueRows(scope);
  const retired = await inChunks(empty, chunk => readEveryPage({ client, table: "physical_bottles", columns: "id,owner_tenant_id,venue_id,lot_id",
    schema: retiredSchema, maxRows: MAX_ROWS, inScope: venue.inScope, narrow: query => venue.narrow(query).eq("retired", true).in("lot_id", chunk) }));
  const once = [...new Set(retired.map(row => row.lot_id))];
  if (once.length === 0) return new Set();
  const origins = await inChunks(once, chunk => readEveryPage({ client, table: "stock_lots",
    columns: "id,owner_tenant_id,disposition:receipt_line_dispositions!stock_lots_origin_disposition_id_owner_tenant_id_fkey!inner("
      + "line:receipt_lines!receipt_line_dispositions_receipt_line_id_owner_tenant_id_fkey!inner(venue_id,receipt_id))",
    schema: originSchema, maxRows: MAX_ROWS, narrow: query => query.eq("owner_tenant_id", scope.tenantId).in("id", chunk),
    inScope: row => row.owner_tenant_id === scope.tenantId && row.disposition.line.venue_id === scope.venueId }));
  const receiptOf = new Map(origins.map(row => [row.id, row.disposition.line.receipt_id]));
  const takenBack = new Set((await inChunks([...new Set(receiptOf.values())], chunk => readEveryPage({ client, table: "stock_movements",
    columns: "id,owner_tenant_id,venue_id,receipt_id", schema: reversalSchema, maxRows: MAX_ROWS, inScope: venue.inScope,
    narrow: query => venue.narrow(query).eq("kind", "reverse").in("receipt_id", chunk) }))).map(row => row.receipt_id));
  return new Set(once.filter(lotId => receiptOf.has(lotId) && !takenBack.has(receiptOf.get(lotId)!)));
}

/**
 * Sealed and open bottles at a place this stock read has no row for, such as one that was switched off. The rule on
 * bottles does not look at the place, so they still count here. The place ids are cut into ranges that together
 * cover every id, and each request leaves out only the seen places of its own range.
 */
async function countUnlistedBottles(client: ReceivingDb, scope: CustodyScope, seenPlaceIds: readonly string[]): Promise<number> {
  const seen = [...new Set(seenPlaceIds.map(id => custodyId.parse(id)))].sort();
  let total = 0;
  for (let from = 0; from === 0 || from < seen.length; from += IDS_PER_READ) {
    const places = seen.slice(from, from + IDS_PER_READ), after = seen[from - 1];
    const last = from + IDS_PER_READ < seen.length ? places[places.length - 1] : undefined;
    total += await countRows(client, { table: "physical_bottles", columns: "id", narrow: query => {
      let narrowed = venueRows(scope).narrow(query).eq("retired", false).in("status", ["sealed", "open"]);
      if (places.length > 0) narrowed = narrowed.not("custody_location_id", "in", `(${places.join(",")})`);
      if (after !== undefined) narrowed = narrowed.gt("custody_location_id", after);
      return last === undefined ? narrowed : narrowed.lt("custody_location_id", last);
    } });
  }
  return total;
}

/**
 * What Count needs to know beyond live stock: which empty deliveries can still be counted, and how many bottles the
 * read could not list. A failure costs only that knowledge, never the stock itself: `unlistedBottles` is then null.
 */
export async function withCountEvidence<T extends { lots: StockLot[]; bottles: LocatedBottle[] }>(client: ReceivingDb, scope: CustodyScope,
  stock: T): Promise<T & { unlistedBottles: number | null }> {
  try {
    const places = [...stock.lots, ...stock.bottles].map(row => row.custodyLocationId);
    const [emptied, unlistedBottles] = await Promise.all([readEmptiedLots(client, scope, stock.lots), countUnlistedBottles(client, scope, places)]);
    return { ...stock, unlistedBottles, lots: stock.lots.map(lot => emptied.has(lot.lotId) ? { ...lot, setUpBefore: true as const } : lot) };
  } catch {
    console.error("[pilot/stock] count evidence read failed; full coverage can't be claimed");
    return { ...stock, unlistedBottles: null };
  }
}
