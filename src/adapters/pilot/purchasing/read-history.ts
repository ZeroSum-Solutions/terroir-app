import {
  buildPurchasingHistory, historyWindow, PurchasingHistoryError,
  type HistoryWindow, type PurchasingHistory, type WindowDays,
} from "@/domains/analytics/market/history";
import type { CustodyScope } from "@/domains/custody/contract";
import type { ReceivingDb } from "../receiving-catalog";
import { readCostAccess } from "./cost-access";
import {
  costRows, EVENTS_TABLE, eventRows, lotRows, moveRows, readCosts, readEvents, readLots, readReversedReceipts, reversalRows,
} from "./ledger-rows";
import { assertUnchanged, countRows, PurchasingReadError } from "./pages";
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
 * The window ends at the moment the answer describes: when the read started, or
 * at the newest entry it returned if that is later. A pour recorded after the
 * read started, or by a database clock that runs ahead, is already out of the
 * stock, so it must be inside the window too.
 */
function windowEnd(startedAt: Date, recordedAt: readonly string[]): Date {
  return new Date(recordedAt.reduce((latest, instant) => Math.max(latest, Date.parse(instant)), startedAt.getTime()));
}

/**
 * The ledger is append-only, so it is read once and then counted again after
 * stock and cost. Equal counts mean no event, delivery, reversal or cost was
 * added from before the stock read until after it: all the parts describe one
 * moment. Both looks at the events use the start of the asked window, which the
 * final window, ending later or at the same time, never goes behind.
 */
async function readOnce(client: ReceivingDb, scope: CustodyScope, asked: HistoryWindow, options: ReadOptions) {
  const [events, moves, lots, reversedReceipts] = await Promise.all([
    readEvents(client, scope, asked.start), countRows(client, moveRows(scope, asked.start)),
    readLots(client, scope), readReversedReceipts(client, scope),
  ]);
  const [stock, costs] = await Promise.all([
    readStock(client, scope, options.now),
    options.includeCost ? readCosts(client, scope) : undefined,
  ]);
  await Promise.all([
    assertUnchanged(client, eventRows(scope, asked.start), events.length),
    assertUnchanged(client, moveRows(scope, asked.start), moves),
    assertUnchanged(client, lotRows(scope), lots.length),
    assertUnchanged(client, reversalRows(scope), reversedReceipts.length),
    costs && assertUnchanged(client, costRows(scope), costs.length),
  ]);
  const window = historyWindow(asked.days, windowEnd(new Date(asked.end),
    [...events.map((event) => event.occurredAt), ...lots.map((lot) => lot.receivedAt)]));
  return { window, ...buildPurchasingHistory(
    { events, lots, reversedReceiptIds: new Set(reversedReceipts), stock, ...(costs ? { costs } : {}) }, window) };
}

const sawTwoMoments = (error: unknown) => (error instanceof PurchasingReadError && error.code === "records_changed")
  || (error instanceof PurchasingHistoryError && error.code === "facts_inconsistent");

/**
 * One venue's purchasing history through the caller's own session client. Read
 * only. The cost query is sent only when `includeCost` is true. A write during
 * the reads discards them; they are repeated once, with a new window end, and
 * then refused. The repeat asks for the cost grant again before its cost query,
 * and leaves cost out when the grant is gone.
 */
export async function readPurchasingHistory(client: ReceivingDb, scope: CustodyScope, options: {
  days: WindowDays; includeCost: boolean; now?: () => Date;
}): Promise<PurchasingRead> {
  const now = options.now ?? (() => new Date());
  let includeCost = options.includeCost;
  for (let attempt = 1; ; attempt++) {
    if (attempt > 1 && includeCost) includeCost = await readCostAccess(client, scope);
    const window = historyWindow(options.days, now());
    try {
      return { status: "available", ...await readOnce(client, scope, window, { includeCost, now }) };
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
