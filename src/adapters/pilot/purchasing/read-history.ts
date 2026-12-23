import {
  buildPurchasingHistory, historyWindow, PurchasingHistoryError,
  type HistoryWindow, type PurchasingHistory, type WindowDays,
} from "@/domains/analytics/market/history";
import type { CustodyScope } from "@/domains/custody/contract";
import type { ReceivingDb } from "../receiving-catalog";
import { EVENTS_TABLE, eventRows, lotRows, readCosts, readEvents, readLots, readReversedReceipts, reversalRows } from "./ledger-rows";
import { assertUnchanged, PurchasingReadError } from "./pages";
import { readStock } from "./stock";

const ATTEMPTS = 2;

export type PurchasingRead = { window: HistoryWindow } & (
  | ({ status: "available" } & PurchasingHistory)
  /** `shorterPeriodMayWork` is false when the limit was reached by a read the period does not narrow. */
  | { status: "unavailable"; reason: "too_much_history"; shorterPeriodMayWork: boolean }
  | { status: "unavailable"; reason: "records_changed" }
);

type ReadOptions = { includeCost: boolean; now: () => Date };

/**
 * The ledger is append-only, so it is read once and then counted again after
 * stock and cost. Equal counts mean no event, delivery or reversal was added
 * from before the stock read until after it: all the parts describe one moment.
 */
async function readOnce(client: ReceivingDb, scope: CustodyScope, window: HistoryWindow, options: ReadOptions): Promise<PurchasingHistory> {
  const [events, lots, reversedReceipts] = await Promise.all([
    readEvents(client, scope, window.start), readLots(client, scope), readReversedReceipts(client, scope),
  ]);
  const [stock, costs] = await Promise.all([
    readStock(client, scope, options.now),
    options.includeCost ? readCosts(client, scope) : undefined,
  ]);
  await Promise.all([
    assertUnchanged(client, eventRows(scope, window.start), events.length),
    assertUnchanged(client, lotRows(scope), lots.length),
    assertUnchanged(client, reversalRows(scope), reversedReceipts.length),
  ]);
  return buildPurchasingHistory(
    { events, lots, reversedReceiptIds: new Set(reversedReceipts), stock, ...(costs ? { costs } : {}) }, window);
}

const sawTwoMoments = (error: unknown) => (error instanceof PurchasingReadError && error.code === "records_changed")
  || (error instanceof PurchasingHistoryError && error.code === "facts_inconsistent");

/**
 * One venue's purchasing history through the caller's own session client. Read
 * only. The cost query is sent only when `includeCost` is true. A write during
 * the reads discards them; they are repeated once, with a new window end, and
 * then refused.
 */
export async function readPurchasingHistory(client: ReceivingDb, scope: CustodyScope, options: {
  days: WindowDays; includeCost: boolean; now?: () => Date;
}): Promise<PurchasingRead> {
  const now = options.now ?? (() => new Date());
  for (let attempt = 1; ; attempt++) {
    const window = historyWindow(options.days, now());
    try {
      return { status: "available", window, ...await readOnce(client, scope, window, { includeCost: options.includeCost, now }) };
    } catch (error) {
      if (error instanceof PurchasingReadError && error.code === "row_limit") {
        return { status: "unavailable", reason: "too_much_history", window,
          shorterPeriodMayWork: error.table === EVENTS_TABLE && options.days > 7 };
      }
      if (!sawTwoMoments(error)) throw error;
      if (attempt === ATTEMPTS) return { status: "unavailable", reason: "records_changed", window };
    }
  }
}
