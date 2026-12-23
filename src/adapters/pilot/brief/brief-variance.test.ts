// @vitest-environment node
import { describe, expect, it } from "vitest";
import { readLiveReconciliationWindow } from "../reconciliation";
import { CLOSE_AT, id, lotRow, NOW, OPEN_AT, SCOPE, stubDb, type TableMap } from "../reconciliation/live-window.fixtures.test-helper";
import { at, venueWeek } from "../reconciliation/live-window.scenario.test-helper";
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

  it("gives the card for a real gap between two named counts", async () => {
    const tables = night({
      lots: [{ lot: LOT, receivedAt: LAST_WEEK }],
      counts: [{ at: OPEN_AT, line: { lot: LOT, after: 10 } }, { at: CLOSE_AT, line: { lot: LOT, before: 10, after: 7 } }],
    });
    const brief = await readBrief(stubDb(tables).client, SCOPE, ACCESS, NOW);
    expect(brief.sources.variance).toBe("ready");
    expect(brief.cards).toHaveLength(1);
    expect(JSON.stringify(brief.cards[0])).toContain("Counted 5,250 ml, 2,250 ml less than records explain");
  });

  it("names both vintages when one is a bottle short and the other a bottle over, though they may have been mixed up", async () => {
    const week = venueWeek();
    week.lot(1, 300, at(1, "10:00"), 5);
    week.lot(2, 301, at(1, "10:00"), 5);
    week.count(10, at(18, "23:00"), [{ lot: 1, after: 5 }, { lot: 2, after: 5 }]);
    week.count(11, at(19, "23:00"), [{ lot: 1, before: 5, after: 4 }, { lot: 2, before: 5, after: 6 }]);
    const tables: TableMap = { ...week.tables(), [COUNT_LIST]: { data: [], error: null } };
    // Two vintages of one wine.
    (tables.stock_lots.data as { disposition: { line: { identity_snapshot: object } } }[]).forEach((lot, index) => Object.assign(lot.disposition.line.identity_snapshot, { wine_id: id(5300), wine_name: "Hill Red", vintage_year: 2021 + index }));
    const view = await readLiveReconciliationWindow(stubDb(tables).client, SCOPE, { includePos: true }, NOW);
    expect(view.packages.map((row) => row.status === "available" && [row.variance, row.attributed, row.unexplained, row.candidates.map((item) => item.kind)]))
      .toEqual([[-750, 0, -750, ["wrong_package_or_vintage"]], [750, 0, 750, ["wrong_package_or_vintage"]]]);
    const [card] = (await readBrief(stubDb(tables).client, SCOPE, ACCESS, NOW)).cards;
    expect(card?.title).toBe("2 count results don't match the records");
    expect(card?.evidence.map((item) => item.label)).toEqual(["Domaine Test · Hill Red · 2021 · 750 ml", "Domaine Test · Hill Red · 2022 · 750 ml"]);
    expect(card?.evidence.map((item) => item.detail)).toEqual([
      "Counted 3,000 ml, 750 ml less than records explain", "Counted 4,500 ml, 750 ml more than records explain",
    ]);
  });
});
