import { PurchasingHistoryError, type HistoryFacts } from "@/domains/analytics/market/history";
import type { CustodyScope } from "@/domains/custody/contract";
import type { ReceivingDb } from "../receiving-catalog";
import { costRows, eventRows, lotRows, moveRows, readCosts, readEvents, readLots, readReversedReceipts, reversalRows } from "./ledger-rows";
import { assertUnchanged, countRows, PurchasingReadError } from "./pages";
import { readStock } from "./stock";

const ATTEMPTS = 2;

/**
 * The ledger is append-only, so it is read once and then counted again after
 * stock and cost. Equal counts mean no event, delivery, reversal or cost was
 * added from before the stock read until after it: all the parts describe one
 * moment. The stock is always read here, after the ledger, and never handed in:
 * one read begun earlier could be older than the deliveries beside it. Both
 * looks at the events use the same start.
 */
export async function readLedgerAndStock(client: ReceivingDb, scope: CustodyScope, options: {
  since: string; includeCost: boolean; now: () => Date;
}): Promise<HistoryFacts> {
  const [events, moves, lots, reversedReceipts] = await Promise.all([
    readEvents(client, scope, options.since), countRows(client, moveRows(scope, options.since)),
    readLots(client, scope), readReversedReceipts(client, scope),
  ]);
  const [stock, costs] = await Promise.all([
    readStock(client, scope, options.now),
    options.includeCost ? readCosts(client, scope) : undefined,
  ]);
  await Promise.all([
    assertUnchanged(client, eventRows(scope, options.since), events.length),
    assertUnchanged(client, moveRows(scope, options.since), moves),
    assertUnchanged(client, lotRows(scope), lots.length),
    assertUnchanged(client, reversalRows(scope), reversedReceipts.length),
    costs && assertUnchanged(client, costRows(scope), costs.length),
  ]);
  return { events, lots, reversedReceiptIds: new Set(reversedReceipts), stock, ...(costs ? { costs } : {}) };
}

const sawTwoMoments = (error: unknown) => (error instanceof PurchasingReadError && error.code === "records_changed")
  || (error instanceof PurchasingHistoryError && error.code === "facts_inconsistent");

/**
 * A write during the reads discards them. They are repeated once, and then
 * refused with `records_changed`. Every other failure is passed on as it is.
 */
export async function atOneMoment<T>(read: (attempt: number) => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await read(attempt);
    } catch (error) {
      if (!sawTwoMoments(error)) throw error;
      if (attempt === ATTEMPTS) throw new PurchasingReadError("records_changed", { cause: error });
    }
  }
}
