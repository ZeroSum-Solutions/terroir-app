import { z } from "zod";

import { readPhysicalStock } from "@/adapters/pilot/physical-stock";
import { readStockSummary } from "@/adapters/pilot/stock-query";
import type { HistoryStock } from "@/domains/analytics/market/history";
import { custodyId, type CustodyScope } from "@/domains/custody/contract";
import type { ReceivingDb } from "../receiving-catalog";
import { MAX_RECEIPT_ROWS } from "./ledger-rows";
import { PurchasingReadError, readEveryPage, venueRows } from "./pages";

/** The stock readers refuse a venue above their row bound, and a row of another venue, with these messages. */
const STOCK_TOO_LARGE = "stock_projection_too_large";
const STOCK_OTHER_VENUE = "stock_scope_mismatch";

/** Places named in one request. A longer list would make a long request line, so more places take more requests. */
export const PLACES_PER_READ = 50;

const unseenRowSchema = z.object({ id: custodyId, owner_tenant_id: custodyId, venue_id: custodyId, lot_id: custodyId });

/**
 * Lots with a sealed or open bottle at a place outside `seenPlaceIds`. The
 * stock readers leave out a place that was switched off; the read rule on
 * bottles does not look at the place, so its bottles still show here. Normally
 * there are none. The place ids are cut into ranges that together cover every
 * id, and each request leaves out only the seen places of its own range.
 */
async function readUnseenLots(client: ReceivingDb, scope: CustodyScope, seenPlaceIds: readonly string[]): Promise<string[]> {
  const seen = [...new Set(seenPlaceIds.map((id) => custodyId.parse(id)))].sort();
  const venue = venueRows(scope);
  const lots = new Set<string>();
  for (let from = 0; from === 0 || from < seen.length; from += PLACES_PER_READ) {
    const places = seen.slice(from, from + PLACES_PER_READ);
    const after = seen[from - 1], last = from + PLACES_PER_READ < seen.length ? places[places.length - 1] : undefined;
    const rows = await readEveryPage({ client, table: "physical_bottles", columns: "id,owner_tenant_id,venue_id,lot_id",
      schema: unseenRowSchema, maxRows: MAX_RECEIPT_ROWS, inScope: venue.inScope,
      narrow: (query) => {
        let narrowed = venue.narrow(query).eq("retired", false).in("status", ["sealed", "open"]);
        if (places.length > 0) narrowed = narrowed.not("custody_location_id", "in", `(${places.join(",")})`);
        if (after !== undefined) narrowed = narrowed.gt("custody_location_id", after);
        return last === undefined ? narrowed : narrowed.lt("custody_location_id", last);
      } });
    for (const row of rows) lots.add(row.lot_id);
  }
  return [...lots];
}

type StockRead = Pick<NonNullable<Awaited<ReturnType<typeof readStockSummary>>>, "lots" | "bottles">;

/**
 * Lots with a sealed bottle at a place where the same read has no sealed
 * balance for them. The stock readers leave out the balance of a stock account
 * that was switched off, but still return its bottles when the place is on.
 */
function lotsWithoutBalance(stock: StockRead): string[] {
  const balances = new Set(stock.lots.map((lot) => `${lot.lotId}:${lot.custodyLocationId}`));
  return stock.bottles.filter(({ bottle, custodyLocationId }) =>
    bottle.status === "sealed" && !balances.has(`${bottle.lotId}:${custodyLocationId}`)).map(({ bottle }) => bottle.lotId);
}

/** The figures of one stock read, and the lots with a bottle it leaves out. The Today brief shares this with purchasing. */
export async function historyStockOf(client: ReceivingDb, scope: CustodyScope, stock: StockRead): Promise<HistoryStock> {
  const unseenLotIds = await readUnseenLots(client, scope,
    [...stock.lots, ...stock.bottles].map((row) => row.custodyLocationId));
  return {
    sealed: stock.lots.map((lot) => ({ lotId: lot.lotId, packageId: lot.identity.packageId,
      packageCount: lot.packageCount, packageVolumeMl: lot.packageVolumeMl })),
    open: stock.bottles.filter(({ bottle }) => bottle.status === "open")
      .map(({ bottle, identity }) => ({ lotId: bottle.lotId, packageId: identity.packageId, remainingMl: bottle.remainingMl })),
    unseenLotIds: [...new Set([...unseenLotIds, ...lotsWithoutBalance(stock)])],
  };
}

/**
 * Stock from the readers the Service and Ask screens use. A failed stock read
 * leaves stock unknown and keeps usage and cost, which do not depend on it. Two
 * failures refuse the whole answer, as in every other read here: reaching a row
 * limit, and a row that belongs to another venue.
 */
export async function readStock(client: ReceivingDb, scope: CustodyScope, now: () => Date): Promise<HistoryStock | null> {
  try {
    const stock = await readStockSummary(client, scope, now) ?? await readPhysicalStock(client, scope, now);
    return await historyStockOf(client, scope, stock);
  } catch (error) {
    if (error instanceof PurchasingReadError && (error.code === "row_limit" || error.code === "scope_mismatch")) throw error;
    if (error instanceof Error && error.message === STOCK_TOO_LARGE) throw new PurchasingReadError("row_limit", { cause: error });
    if (error instanceof Error && error.message === STOCK_OTHER_VENUE) throw new PurchasingReadError("scope_mismatch", { cause: error });
    console.error("[pilot/purchasing] stock read failed; stock is reported unknown");
    return null;
  }
}
