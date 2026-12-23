// @vitest-environment node
import { describe, expect, it } from "vitest";
import { readLiveReconciliationWindow } from "../reconciliation";
import { CLOSE_AT, id, lotRow, NOW, OPEN_AT, SCOPE, stubDb, type TableMap } from "../reconciliation/live-window.fixtures.test-helper";
import { readBrief } from ".";
import { COUNT_LIST, type Row } from "./venue-rows.test-helper";

/*
 * The variance card on top of the real comparison, not a stand-in. Each case is an ordinary night
 * in which nothing is missing, so a card would accuse someone of a loss that never happened.
 */

const ACCESS = { reconcilePos: true, service: false, count: false };
const WINE = 100, LOT = 102, OTHER_LOT = 103, BOTTLE = 110, OTHER_BOTTLE = 111, PLACE = 120;
const MID = "2026-12-20T18:00:00.000000Z";
const scoped = { owner_tenant_id: SCOPE.tenantId, venue_id: SCOPE.venueId };

type Line = { lot: number; bottle?: number; before?: number; after: number };
const change = (n: number, kind: string, when: string, operation: number, { lot, bottle, before, after }: Line): Row => {
  const unit = bottle === undefined ? "packageCount" : "remainingMl";
  return {
    ...scoped, id: id(n), operation_id: id(operation), lot_id: id(lot), bottle_id: bottle === undefined ? null : id(bottle), custody_location_id: id(PLACE),
    event_kind: kind, before_state: { [unit]: before ?? after }, after_state: { [unit]: after }, occurred_at: when, reverses_event_id: null,
  };
};

/** One wine at one venue: its lots, its saved counts in order, and what happened besides. */
function night(options: { lots: { lot: number; receivedAt: string }[]; counts: { at: string; line: Line }[]; events?: Row[]; undone?: [number, number] }): TableMap {
  const lots = options.lots.map(({ lot, receivedAt }) => {
    const row = lotRow(id(lot), id(WINE), id(101), "Hill Red", id(lot + 1000));
    row.origin_disposition_id = row.disposition.id = id(lot + 2000);
    row.disposition.receipt_line_id = row.disposition.line.id = id(lot + 3000);
    row.disposition.line.receipt.received_at = receivedAt;
    return row;
  });
  const tables: Record<string, Row[]> = {
    pilot_count_sessions: options.counts.map(({ at }, n) => ({ ...scoped, id: id(10 + n), operation_id: id(20 + n), cutoff: at })),
    pilot_count_reconciliations: options.counts.map(({ at }, n) => ({ session_id: id(10 + n), operation_id: id(30 + n), observed_at: at })),
    physical_stock_events: [
      ...options.counts.map(({ at, line }, n) => change(300 + n, line.bottle === undefined ? "sealed_count" : "count", at, 30 + n, line)),
      ...options.events ?? [],
    ],
    stock_lots: lots,
    stock_movements: options.lots.map(({ lot, receivedAt }) => ({
      ...scoped, id: id(lot + 4000), receipt_id: id(lot + 1000), kind: "receive", occurred_at: receivedAt, reverses_movement_id: null,
    })),
    [COUNT_LIST]: options.undone ? [{
      kind: "count.commit", undoState: "undone", result: { sessionId: id(options.undone[0]) }, undoResult: { sessionId: id(options.undone[1]) },
    }] : [],
  };
  return Object.fromEntries(Object.entries(tables).map(([name, data]) => [name, { data, error: null }]));
}

const LAST_WEEK = "2026-12-13T10:00:00.000000Z";

describe("variance card over the real comparison", () => {
  it.each([
    ["a wrong count was undone", night({
      lots: [{ lot: LOT, receivedAt: LAST_WEEK }], undone: [11, 12],
      counts: [
        { at: OPEN_AT, line: { lot: LOT, after: 10 } }, { at: MID, line: { lot: LOT, before: 10, after: 4 } },
        { at: CLOSE_AT, line: { lot: LOT, before: 4, after: 10 } },
      ],
    })],
    ["a delivery of the same wine was not counted", night({
      lots: [{ lot: LOT, receivedAt: LAST_WEEK }, { lot: OTHER_LOT, receivedAt: MID }],
      counts: [{ at: OPEN_AT, line: { lot: LOT, after: 10 } }, { at: CLOSE_AT, line: { lot: LOT, after: 10 } }],
    })],
    ["wine was wasted from an open bottle nobody counted", night({
      lots: [{ lot: LOT, receivedAt: LAST_WEEK }],
      counts: [{ at: OPEN_AT, line: { lot: LOT, bottle: BOTTLE, after: 600 } }, { at: CLOSE_AT, line: { lot: LOT, bottle: BOTTLE, after: 600 } }],
      events: [change(400, "waste", MID, 40, { lot: LOT, bottle: OTHER_BOTTLE, before: 500, after: 400 })],
    })],
  ])("gives no card when %s", async (_name, tables) => {
    // The comparison did read this wine: the silence below is a refusal, not a missing row.
    const view = await readLiveReconciliationWindow(stubDb(tables).client, SCOPE, { includePos: true }, NOW);
    expect(view.packages.map((row) => row.packageId)).toEqual([id(WINE)]);
    expect((await readBrief(stubDb(tables).client, SCOPE, ACCESS, NOW)).cards).toEqual([]);
  });

  /*
   * The comparison does not yet name the counts behind a difference, so even a real one is refused.
   * The day it does, the first expectation fails: require the card then, with the detail
   * "Counted 5,250 ml, 2,250 ml less than records explain".
   */
  it("refuses even a real gap while the comparison does not name the two counts behind it", async () => {
    const tables = night({
      lots: [{ lot: LOT, receivedAt: LAST_WEEK }],
      counts: [{ at: OPEN_AT, line: { lot: LOT, after: 10 } }, { at: CLOSE_AT, line: { lot: LOT, before: 10, after: 7 } }],
    });
    const view = await readLiveReconciliationWindow(stubDb(tables).client, SCOPE, { includePos: true }, NOW);
    const brief = await readBrief(stubDb(tables).client, SCOPE, ACCESS, NOW);
    expect(view.packages.filter((row) => "window" in row)).toEqual([]);
    expect(brief).toMatchObject({ cards: [], sources: { variance: "unavailable" } });
  });
});
