import { readPhysicalStock } from "@/adapters/pilot/physical-stock";
import { readStockSummary } from "@/adapters/pilot/stock-query";
import {
  buildPurchasingHistory, historyWindow,
  type HistoryStock, type HistoryWindow, type PurchasingHistory, type WindowDays,
} from "@/domains/analytics/market/history";
import type { CustodyScope } from "@/domains/custody/contract";
import type { ReceivingDb } from "../receiving-catalog";
import { readCosts, readEvents, readLots, readReversedReceipts } from "./ledger-rows";
import { PurchasingReadError } from "./pages";

/** The stock readers refuse a venue above their row bound with this message. */
const STOCK_TOO_LARGE = "stock_projection_too_large";

/**
 * Stock from the readers the Service and Ask screens use. A failed stock read
 * leaves stock unknown and keeps usage and cost, which do not depend on it.
 * Reaching the row limit is different: it refuses the whole answer.
 */
async function readStock(client: ReceivingDb, scope: CustodyScope, now: () => Date): Promise<HistoryStock | null> {
  try {
    const stock = await readStockSummary(client, scope, now) ?? await readPhysicalStock(client, scope, now);
    return {
      sealed: stock.lots.map((lot) => ({ lotId: lot.lotId, packageId: lot.identity.packageId,
        packageCount: lot.packageCount, packageVolumeMl: lot.packageVolumeMl })),
      open: stock.bottles.filter(({ bottle }) => bottle.status === "open")
        .map(({ bottle, identity }) => ({ packageId: identity.packageId, remainingMl: bottle.remainingMl })),
    };
  } catch (error) {
    if (error instanceof Error && error.message === STOCK_TOO_LARGE) throw new PurchasingReadError("row_limit", { cause: error });
    console.error("[pilot/purchasing] stock read failed; stock is reported unknown");
    return null;
  }
}

export type PurchasingRead = { window: HistoryWindow } & (
  | ({ status: "available" } & PurchasingHistory)
  | { status: "unavailable"; reason: "too_much_history" }
);

/**
 * One venue's purchasing history through the caller's own session client. Read
 * only. The cost query is sent only when `includeCost` is true.
 *
 * Order matters: events first, then the lots they point to, so a delivery that
 * arrives in between is never an event without a lot; stock after the lots, so
 * a new lot is never a lot without a balance.
 */
export async function readPurchasingHistory(client: ReceivingDb, scope: CustodyScope, options: {
  days: WindowDays; includeCost: boolean; now?: () => Date;
}): Promise<PurchasingRead> {
  const now = options.now ?? (() => new Date());
  const window = historyWindow(options.days, now());
  try {
    const events = await readEvents(client, scope, window.start);
    const lots = await readLots(client, scope);
    const [reversedReceiptIds, stock, costs] = await Promise.all([
      readReversedReceipts(client, scope),
      readStock(client, scope, now),
      options.includeCost ? readCosts(client, scope) : undefined,
    ]);
    return { status: "available", window,
      ...buildPurchasingHistory({ events, lots, reversedReceiptIds, stock, ...(costs ? { costs } : {}) }, window) };
  } catch (error) {
    if (error instanceof PurchasingReadError && error.code === "row_limit") {
      return { status: "unavailable", reason: "too_much_history", window };
    }
    throw error;
  }
}
