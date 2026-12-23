import {
  buildPurchasingHistory, historyWindow,
  type HistoryWindow, type PurchasingHistory, type WindowDays,
} from "@/domains/analytics/market/history";
import type { CustodyScope } from "@/domains/custody/contract";
import type { ReceivingDb } from "../receiving-catalog";
import { readCostAccess } from "./cost-access";
import { EVENTS_TABLE } from "./ledger-rows";
import { atOneMoment, readLedgerAndStock } from "./one-moment";
import { PurchasingReadError } from "./pages";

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

/** Both looks at the events use the start of the asked window, which the final window, ending later or at the same time, never goes behind. */
async function readOnce(client: ReceivingDb, scope: CustodyScope, asked: HistoryWindow, options: ReadOptions) {
  const facts = await readLedgerAndStock(client, scope, { since: asked.start, ...options });
  const window = historyWindow(asked.days, windowEnd(new Date(asked.end),
    [...facts.events.map((event) => event.occurredAt), ...facts.lots.map((lot) => lot.receivedAt)]));
  return { window, ...buildPurchasingHistory(facts, window) };
}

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
  let includeCost = options.includeCost, window = historyWindow(options.days, now());
  try {
    return await atOneMoment(async (attempt) => {
      if (attempt > 1) {
        if (includeCost) includeCost = await readCostAccess(client, scope);
        window = historyWindow(options.days, now());
      }
      return { status: "available", ...await readOnce(client, scope, window, { includeCost, now }) };
    });
  } catch (error) {
    if (!(error instanceof PurchasingReadError)) throw error;
    if (error.code === "row_limit") {
      return { status: "unavailable", reason: "too_much_history", window,
        shorterPeriodMayWork: error.table === EVENTS_TABLE && options.days > 7 };
    }
    if (error.code === "records_changed") return { status: "unavailable", reason: "records_changed", window };
    throw error;
  }
}
