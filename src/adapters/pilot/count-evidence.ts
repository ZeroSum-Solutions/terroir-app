import { z } from "zod";
import { custodyId, type CustodyScope } from "@/domains/custody/contract";
import type { LocatedBottle, StockLot } from "@/domains/custody/stock-read";
import { countRows, readEveryPage, venueRows } from "./purchasing/pages";
import type { ReceivingDb } from "./receiving-catalog";

/** Ids named in one request. A longer list would make a long request line, so more ids take more requests. */
const IDS_PER_READ = 50;
const MAX_ROWS = 10_000;
const scoped = { owner_tenant_id: custodyId, venue_id: custodyId };
const trackedSchema = z.object({ id: custodyId, ...scoped, lot_id: custodyId });
const reversalSchema = z.object({ id: custodyId, ...scoped, receipt_id: custodyId });
const originSchema = z.object({ id: custodyId, owner_tenant_id: custodyId,
  disposition: z.object({ line: z.object({ venue_id: custodyId, receipt_id: custodyId }) }) });
/** `account` is null when the person may not see it: the read rules leave out accounts that were switched off, and those at a place that was. */
const hiddenBalanceSchema = z.object({ owner_tenant_id: custodyId, lot_id: custodyId, account_id: custodyId, quantity: z.number().int().positive(), account: z.null(),
  lot: z.object({ disposition: z.object({ line: z.object({ venue_id: custodyId }) }) }) });

/** Stock waits for these checks, and a screen gives up on stock after 15 seconds, so they stop well before that. */
const CHECK_LIMIT_MS = 5_000;
/** Requests one check sends at the same time. */
const READS_AT_ONCE = 4;
type Check = { /** Throws once the time is up, so nothing more is asked for an answer nobody waits for. */ goOn: () => void };

/** Reads every batch, a few at once. One that fails doesn't stop the others; the first failure is thrown when all are done. */
async function inBatches<T>(items: readonly T[], check: Check, read: (batch: T[], from: number) => Promise<void>): Promise<void> {
  let next = 0; const failed: unknown[] = [];
  const work = async () => {
    while (next < items.length) {
      const from = next; next += IDS_PER_READ;
      try { check.goOn(); await read(items.slice(from, from + IDS_PER_READ), from); } catch (error) { failed.push(error); }
    }
  };
  await Promise.all(Array.from({ length: READS_AT_ONCE }, work));
  if (failed.length > 0) throw failed[0];
}

/**
 * Deliveries that were set up once and are now counted down to nothing. Their bottles were retired by a count, so no
 * live bottle says they were set up, but the database still accepts a count of them. Taking a receipt back retires its
 * bottles too: that delivery is no longer the venue's, so it is left out. `found` starts with null for every delivery
 * asked about. A batch that finishes says true or takes the delivery out, so one that fails or comes late leaves only its own unknown.
 */
async function readEmptiedLots(client: ReceivingDb, scope: CustodyScope, lots: readonly StockLot[], found: Map<string, true | null>, check: Check): Promise<void> {
  const holding = new Set(lots.filter(lot => lot.materializedCount > 0 || lot.packageCount > 0).map(lot => lot.lotId));
  const empty = [...new Set(lots.map(lot => lot.lotId))].filter(lotId => !holding.has(lotId));
  for (const lotId of empty) found.set(lotId, null);
  const venue = venueRows(scope);
  const setUpIn = async (chunk: string[]): Promise<string[]> => {
    const retired = await readEveryPage({ client, table: "physical_bottles", columns: "id,owner_tenant_id,venue_id,lot_id",
      schema: trackedSchema, maxRows: MAX_ROWS, inScope: venue.inScope, narrow: query => venue.narrow(query).eq("retired", true).in("lot_id", chunk) });
    const once = [...new Set(retired.map(row => row.lot_id))];
    if (once.length === 0) return [];
    check.goOn();
    const origins = await readEveryPage({ client, table: "stock_lots",
      columns: "id,owner_tenant_id,disposition:receipt_line_dispositions!stock_lots_origin_disposition_id_owner_tenant_id_fkey!inner("
        + "line:receipt_lines!receipt_line_dispositions_receipt_line_id_owner_tenant_id_fkey!inner(venue_id,receipt_id))",
      schema: originSchema, maxRows: MAX_ROWS, narrow: query => query.eq("owner_tenant_id", scope.tenantId).in("id", once),
      inScope: row => row.owner_tenant_id === scope.tenantId && row.disposition.line.venue_id === scope.venueId });
    if (origins.length === 0) return [];
    check.goOn();
    const receipts = [...new Set(origins.map(row => row.disposition.line.receipt_id))];
    const takenBack = new Set((await readEveryPage({ client, table: "stock_movements",
      columns: "id,owner_tenant_id,venue_id,receipt_id", schema: reversalSchema, maxRows: MAX_ROWS, inScope: venue.inScope,
      narrow: query => venue.narrow(query).eq("kind", "reverse").in("receipt_id", receipts) })).map(row => row.receipt_id));
    return origins.filter(row => !takenBack.has(row.disposition.line.receipt_id)).map(row => row.id);
  };
  await inBatches(empty, check, async chunk => {
    const setUp = new Set(await setUpIn(chunk));
    for (const lotId of chunk) if (setUp.has(lotId)) found.set(lotId, true); else found.delete(lotId);
  });
}

/**
 * Sealed and open bottles at a place this stock read has no row for, such as one that was switched off. The rule on
 * bottles does not look at the place, so they still count here. The place ids are cut into ranges that together
 * cover every id, and each request leaves out only the seen places of its own range.
 */
async function countUnlistedBottles(client: ReceivingDb, scope: CustodyScope, seenPlaceIds: readonly string[], check: Check): Promise<number> {
  const seen = [...new Set(seenPlaceIds.map(id => custodyId.parse(id)))].sort();
  let total = 0;
  const read = async (places: readonly string[], from: number) => {
    const after = seen[from - 1], last = from + IDS_PER_READ < seen.length ? places[places.length - 1] : undefined;
    const rows = await countRows(client, { table: "physical_bottles", columns: "id", narrow: query => {
      let narrowed = venueRows(scope).narrow(query).eq("retired", false).in("status", ["sealed", "open"]);
      if (places.length > 0) narrowed = narrowed.not("custody_location_id", "in", `(${places.join(",")})`);
      if (after !== undefined) narrowed = narrowed.gt("custody_location_id", after);
      return last === undefined ? narrowed : narrowed.lt("custody_location_id", last);
    } });
    total += rows;
  };
  if (seen.length === 0) await read([], 0); else await inBatches(seen, check, read);
  return total;
}

/**
 * Bottles that were received but never set up, where the read has no total for them because the place or its account
 * was switched off. A delivery that was set up has a row for each bottle, and those are found by their own reads.
 */
async function countUnlistedPackages(client: ReceivingDb, scope: CustodyScope, check: Check): Promise<number> {
  const rows: z.infer<typeof hiddenBalanceSchema>[] = [];
  for (let cursor: [string, string] | undefined; ;) {
    check.goOn();
    let query = client.from("stock_balances").select("owner_tenant_id,lot_id,account_id,quantity,account:stock_accounts(id),"
      + "lot:stock_lots!inner(disposition:receipt_line_dispositions!inner(line:receipt_lines!inner(venue_id)))")
      .eq("owner_tenant_id", scope.tenantId).eq("unit_kind", "package").gt("quantity", 0).is("account", null)
      .eq("lot.disposition.line.venue_id", scope.venueId).order("lot_id").order("account_id").range(0, 999);
    if (cursor) query = query.or(`lot_id.gt.${cursor[0]},and(lot_id.eq.${cursor[0]},account_id.gt.${cursor[1]})`);
    const { data, error } = await query;
    if (error || !Array.isArray(data) || rows.length + data.length > MAX_ROWS) throw new Error("count_evidence_unavailable");
    if (data.length === 0) break;
    const page = data.map(row => hiddenBalanceSchema.parse(row)), last = page[page.length - 1];
    if (page.some(row => row.owner_tenant_id !== scope.tenantId || row.lot.disposition.line.venue_id !== scope.venueId)) throw new Error("stock_scope_mismatch");
    if (cursor && `${last.lot_id}:${last.account_id}` <= cursor.join(":")) throw new Error("stock_cursor_invalid");
    rows.push(...page); cursor = [last.lot_id, last.account_id];
  }
  if (rows.length === 0) return 0;
  const venue = venueRows(scope);
  const setUp = new Set<string>();
  await inBatches([...new Set(rows.map(row => row.lot_id))], check, async chunk => {
    for (const row of await readEveryPage({ client, table: "physical_bottles", columns: "id,owner_tenant_id,venue_id,lot_id", schema: trackedSchema,
      maxRows: MAX_ROWS, inScope: venue.inScope, narrow: query => venue.narrow(query).in("lot_id", chunk) })) setUp.add(row.lot_id);
  });
  return rows.filter(row => !setUp.has(row.lot_id)).reduce((sum, row) => sum + row.quantity, 0);
}

/**
 * What Count needs to know beyond live stock: which empty deliveries can still be counted, and how many bottles the
 * read could not list. A failure or a slow answer costs only that knowledge, never the stock itself, and neither check
 * costs the other: `unlistedBottles` is null whenever something wasn't checked, so full coverage is never claimed on a guess.
 */
export async function withCountEvidence<T extends { lots: StockLot[]; bottles: LocatedBottle[] }>(client: ReceivingDb, scope: CustodyScope,
  stock: T): Promise<T & { unlistedBottles: number | null }> {
  let over = false, timer: ReturnType<typeof setTimeout> | undefined;
  const check: Check = { goOn: () => { if (over) throw new Error("count_evidence_too_slow"); } };
  const timeUp = new Promise<never>((_, reject) => { timer = setTimeout(() => { over = true; reject(new Error("count_evidence_too_slow")); }, CHECK_LIMIT_MS); });
  const inTime = <V>(read: Promise<V>, what: string): Promise<V | null> => Promise.race([read, timeUp]).catch(() => {
    console.error(`[pilot/stock] ${what} could not be checked for Count; full coverage can't be claimed`);
    return null;
  });
  const places = [...stock.lots, ...stock.bottles].map(row => row.custodyLocationId), emptied = new Map<string, true | null>();
  const [emptiedRead, unlisted] = await Promise.all([inTime(readEmptiedLots(client, scope, stock.lots, emptied, check).then(() => true), "emptied deliveries"),
    inTime(Promise.all([countUnlistedBottles(client, scope, places, check), countUnlistedPackages(client, scope, check)]), "unlisted bottles")]);
  clearTimeout(timer);
  return { ...stock, unlistedBottles: emptiedRead && unlisted ? unlisted[0] + unlisted[1] : null,
    lots: stock.lots.map(lot => { const setUpBefore = emptied.get(lot.lotId); return setUpBefore === undefined ? lot : { ...lot, setUpBefore }; }) };
}
