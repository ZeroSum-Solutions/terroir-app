import { describe, expect, it } from "vitest";

import { readLiveReconciliationWindow } from "./index";
import { CLOSE_AT, id, NOW, OPEN_AT, SCOPE, stubDb, threeBottleShortageTables, type TableMap } from "./live-window.fixtures.test-helper";

const PACKAGE = id(100), LOT = id(102), BOTTLE = id(110), OPEN_OP = id(20), CLOSE_OP = id(21);
const owner = { owner_tenant_id: SCOPE.tenantId, venue_id: SCOPE.venueId };
const at = (time: string) => `2026-12-20T${time}.000000Z`;
const sealed = { status: "sealed", remainingMl: 750 }, gone = { status: "closed", remainingMl: 0 };
const open = (remainingMl: number) => ({ status: "open", remainingMl });

type Row = Record<string, unknown>;
const event = (n: number, kind: string, before: Row, after: Row, time: string, change: Row = {}): Row => ({
  ...owner, id: id(n), operation_id: id(n + 100), bottle_id: BOTTLE, lot_id: LOT, event_kind: kind,
  before_state: before, after_state: after, occurred_at: time, reverses_event_id: null, movement_id: id(n + 200), ...change,
});
const undo = (n: number, of: number, before: Row, after: Row, time: string) =>
  event(n, "undo", before, after, time, { reverses_event_id: id(of) });
const sealedCount = (n: number, operation: string, packages: number, time: string) =>
  event(n, "sealed_count", { packageCount: packages }, { packageCount: packages }, time, { operation_id: operation, bottle_id: null });
const openCount = (n: number, operation: string, ml: number, time: string) =>
  event(n, "count", open(ml), open(ml), time, { operation_id: operation });
/** The ledger movement of the event with the same number. */
const reason = (n: number, reasonCode: string, time: string): Row =>
  ({ ...owner, id: id(n + 200), kind: "write_off", reason_code: reasonCode, occurred_at: time });
const comp = (n: number, pour: number, time: string): Row => ({ ...owner, id: id(n), pour_event_id: id(pour), recorded_at: time });

function read(events: Row[], more: { movements?: Row[]; comps?: Row[]; cellar?: Row[] } = {}) {
  const base = threeBottleShortageTables();
  const tables: TableMap = {
    ...base, physical_stock_events: { data: events, error: null },
    stock_movements: { data: more.movements ?? [], error: null }, pilot_pour_comps: { data: more.comps ?? [], error: null },
    ...(more.cellar ? { stock_cellar: { data: more.cellar, error: null } } : {}), pilot_pos_observations: { data: [], error: null }, pilot_pos_links: { data: [], error: null },
  };
  return { view: readLiveReconciliationWindow(stubDb(tables).client, SCOPE, {}, NOW) };
}

async function row(...args: Parameters<typeof read>) {
  const view = await read(...args).view;
  expect(view.packages).toHaveLength(1);
  const found = view.packages[0];
  if (found.status === "unavailable") throw new Error(`unavailable: ${found.message}`);
  const balance = view.result!.rows.find((item) => item.packageId === PACKAGE)!;
  if (!("effects" in balance)) throw new Error("no effects");
  return { expected: found.expected, variance: found.variance, unexplained: found.unexplained, effects: balance.effects,
    candidates: balance.candidates.map((item) => item.kind) };
}

describe("write-offs in a live window", () => {
  it.each([["broken", "breakage"], ["corked", "waste"], ["other", "waste"]])(
    "names a sealed bottle written off as %s, so nothing is missing", async (code, kind) => {
      const result = await row(
        [sealedCount(310, OPEN_OP, 10, OPEN_AT), event(330, "write_off", sealed, gone, at("20:00:00")), sealedCount(311, CLOSE_OP, 9, CLOSE_AT)],
        { movements: [reason(330, code, at("20:00:00"))] });
      expect(result).toMatchObject({ expected: 6750, variance: 0, unexplained: 0, candidates: [] });
      expect(result.effects).toContainEqual(expect.objectContaining({ id: id(530), kind, commercialDeltaMl: 0, physicalDeltaMl: 0, documentsId: id(330) }));
      expect(result.effects).toContainEqual(expect.objectContaining({ id: id(330), kind: "waste", commercialDeltaMl: -750, physicalDeltaMl: -750 }));
    });

  it("keeps the counts comparable when an open bottle counted at opening is written off", async () => {
    const result = await row([
      sealedCount(310, OPEN_OP, 5, OPEN_AT), openCount(312, OPEN_OP, 400, OPEN_AT),
      event(330, "write_off", open(400), gone, at("20:00:00")), sealedCount(311, CLOSE_OP, 5, CLOSE_AT),
    ], { movements: [reason(330, "spoiled", at("20:00:00"))] });
    expect(result).toMatchObject({ expected: 3750, variance: 0, unexplained: 0, candidates: [] });
  });

  it("still refuses to compare when the write-off was undone and the bottle was not counted at closing", async () => {
    const view = await read([
      sealedCount(310, OPEN_OP, 5, OPEN_AT), openCount(312, OPEN_OP, 400, OPEN_AT),
      event(330, "write_off", open(400), gone, at("20:00:00")), undo(331, 330, gone, open(400), at("20:05:00")),
      sealedCount(311, CLOSE_OP, 5, CLOSE_AT),
    ], { movements: [reason(330, "spoiled", at("20:00:00"))] }).view;
    expect(view.packages).toMatchObject([{ status: "unavailable" }]);
  });

  it("nets an undone write-off to nothing", async () => {
    const result = await row([
      sealedCount(310, OPEN_OP, 10, OPEN_AT), event(330, "write_off", sealed, gone, at("20:00:00")),
      undo(331, 330, gone, sealed, at("20:05:00")), sealedCount(311, CLOSE_OP, 10, CLOSE_AT),
    ], { movements: [reason(330, "broken", at("20:00:00"))] });
    expect(result).toMatchObject({ expected: 7500, variance: 0, unexplained: 0 });
  });

  it("puts back an open bottle whose earlier write-off is undone in the window", async () => {
    const before = "2026-12-20T15:00:00.000000Z";
    const events = [
      event(330, "write_off", open(400), gone, before), sealedCount(310, OPEN_OP, 5, OPEN_AT),
      undo(331, 330, gone, open(400), at("20:00:00")), sealedCount(311, CLOSE_OP, 5, CLOSE_AT), openCount(313, CLOSE_OP, 400, CLOSE_AT),
    ];
    const result = await row(events, { movements: [reason(330, "corked", before)] });
    expect(result).toMatchObject({ expected: 4150, variance: 0, unexplained: 0 });
    // The write-off itself belongs to the earlier window: only its undo counts here.
    expect(result.effects.map((item) => item.id)).toEqual([id(331)]);
  });

  it("still shows a bottle that went missing when an earlier write-off is undone in the same window", async () => {
    const before = "2026-12-20T15:00:00.000000Z";
    const result = await row([
      event(330, "write_off", sealed, gone, before), sealedCount(310, OPEN_OP, 5, OPEN_AT),
      { ...undo(331, 330, gone, sealed, at("20:00:00")), custody_location_id: id(120) }, sealedCount(311, CLOSE_OP, 5, CLOSE_AT),
    ], { movements: [reason(330, "corked", before)], cellar: [{ ...owner, lot_id: LOT, custody_location_id: id(120), package_count: 5 }] });
    expect(result).toMatchObject({ expected: 4500, variance: -750, unexplained: -750, candidates: [] });
  });

  it("fails the read when a write-off has no reason row", async () => {
    await expect(read([
      sealedCount(310, OPEN_OP, 10, OPEN_AT), event(330, "write_off", sealed, gone, at("20:00:00")), sealedCount(311, CLOSE_OP, 9, CLOSE_AT),
    ]).view).rejects.toMatchObject({ code: "reconciliation_read_unavailable" });
  });
});

describe("comped pours in a live window", () => {
  const poured = (pourTime: string, opening: number, closing: number) => [
    sealedCount(310, OPEN_OP, 5, OPEN_AT), openCount(312, OPEN_OP, opening, OPEN_AT),
    event(340, "pour", open(400), open(250), pourTime), sealedCount(311, CLOSE_OP, 5, CLOSE_AT), openCount(313, CLOSE_OP, closing, CLOSE_AT),
  ];

  it("does not call a comped pour unmatched", async () => {
    const pours = poured(at("19:00:00"), 400, 250);
    expect(await row(pours)).toMatchObject({ variance: -150, candidates: ["unmatched_pour"] });
    const result = await row(pours, { comps: [comp(350, 340, at("19:05:00"))] });
    expect(result).toMatchObject({ variance: 0, unexplained: 0, candidates: [] });
    expect(result.effects).toContainEqual(expect.objectContaining({ id: id(350), kind: "comp", commercialDeltaMl: -150, physicalDeltaMl: 0 }));
  });

  it("leaves out the comp of a pour that was undone", async () => {
    const events = [...poured(at("19:00:00"), 400, 400), undo(341, 340, open(250), open(400), at("19:10:00"))];
    const result = await row(events, { comps: [comp(350, 340, at("19:05:00"))] });
    expect(result).toMatchObject({ variance: 0, unexplained: 0 });
    expect(result.effects.map((item) => item.kind)).not.toContain("comp");
  });

  it("reads the earlier pour that a comp in the window names", async () => {
    const pourTime = "2026-12-20T15:30:00.000000Z", comps = [comp(350, 340, at("17:00:00"))];
    const result = await row(poured(pourTime, 250, 250), { comps });
    expect(result).toMatchObject({ variance: 150, unexplained: 0, candidates: ["pour_in_earlier_window"] });
    await expect(read(poured(pourTime, 250, 250).filter((item) => item.id !== id(340)), { comps }).view)
      .rejects.toMatchObject({ code: "reconciliation_read_unavailable" });
  });
});
