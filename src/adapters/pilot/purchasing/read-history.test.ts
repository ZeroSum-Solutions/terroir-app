import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { readCostAccess } from "./cost-access";
import { MAX_EVENTS, MAX_RECEIPT_ROWS } from "./ledger-rows";
import { readPurchasingHistory } from "./read-history";
import { PLACES_PER_READ } from "./stock";
import {
  balanceRow, bottleRow, BUSINESS, costRow, daysAgo, event, grant, id, LOT, lotRow, NOW, OTHER_BUSINESS, OTHER_VENUE, PACKAGE, pourRow, reversalRow, SCOPE,
  sealedGroup, stockPage, VENUE, venueClient, type VenueOptions,
} from "./venue.fixtures.test-helper";

beforeEach(() => { vi.spyOn(console, "error").mockImplementation(() => undefined); });
afterEach(() => vi.restoreAllMocks());

const read = (options: VenueOptions = {}, includeCost = true) => {
  const venue = venueClient(options);
  return { venue, result: readPurchasingHistory(venue.client, SCOPE, { days: 28, includeCost, now: () => NOW }) };
};

describe("readPurchasingHistory", () => {
  it("turns ledger rows into figures with the caller's client", async () => {
    const first = pourRow(1, 280, 2), undone = pourRow(2, 150, 3);
    const { venue, result } = read({
      tables: {
        physical_stock_events: [first, undone, event(3, "undo", { remainingMl: 600 }, { remainingMl: 750 }, 1, id(1002)),
          event(4, "waste", { remainingMl: 100 }, { remainingMl: 60 }, 1), event(5, "sealed_count", { packageCount: 5 }, { packageCount: 4 }, 1),
          event(6, "open", { remainingMl: 750 }, { remainingMl: 750 }, 1), pourRow(7, 500, 40)],
        stock_lots: [lotRow(), lotRow(1, daysAgo(10)), lotRow(2, daysAgo(5))],
        stock_movements: [reversalRow(2), { ...reversalRow(1), id: id(850), kind: "receive" }],
        stock_receipt_costs: [costRow(0, "1500"), costRow(1, "1650"), costRow(2, "9900")],
      },
      rpc: () => ({ data: stockPage({ [LOT]: 0, [id(101)]: 2, [id(102)]: 0 }, 60), error: null }),
    });
    expect(await result).toMatchObject({
      status: "available", historyStart: daysAgo(60), window: { days: 28, start: daysAgo(28), end: daysAgo(0) },
      rows: [{ packageId: PACKAGE, usageMl: 280, wasteMl: 40, countAdjustmentMl: -750,
        onHand: { state: "known", ml: 1560, sealedPackages: 2, openMl: 60 }, daysOfSupply: { state: "known", days: 156 },
        evidence: { pours: 1, wastes: 1, undone: 1, countAdjustments: 1, receipts: 2 },
        cost: { state: "compared", changeMinor: "150", changePercent: "10.0" } }],
    });
    expect(venue.reads.find((entry) => entry.table === "stock_receipt_costs")?.columns).toContain("amount_minor::text");
    // Till records never reach usage: they are not read at all.
    expect(venue.tablesRead().some((table) => table.includes("pos"))).toBe(false);
  });

  it("counts a bottle written off as waste, unless it was taken back", async () => {
    const { result } = read({ tables: { physical_stock_events: [
      pourRow(1, 280, 2), event(2, "write_off", { remainingMl: 750 }, { remainingMl: 0 }, 2),
      event(3, "write_off", { remainingMl: 400 }, { remainingMl: 0 }, 1), event(4, "undo", { remainingMl: 0 }, { remainingMl: 400 }, 1, id(1003)),
    ] } });
    expect(await result).toMatchObject({ rows: [{ usageMl: 280, wasteMl: 750, evidence: { pours: 1, wastes: 1, undone: 1 } }] });
  });

  it("sends no cost query and returns no cost field without the grant", async () => {
    const { venue, result } = read({}, false);
    expect(JSON.stringify(await result)).not.toMatch(/cost|currency|minor/i);
    expect(venue.tablesRead()).not.toContain("stock_receipt_costs");
  });

  it("scopes every read to the business and venue", async () => {
    const { venue, result } = read();
    await result;
    for (const table of ["physical_stock_events", "stock_movements", "stock_receipt_costs"]) {
      expect(venue.reads.find((entry) => entry.table === table)?.filters)
        .toEqual(expect.arrayContaining([["eq", "owner_tenant_id", BUSINESS], ["eq", "venue_id", VENUE]]));
    }
    expect(venue.reads.find((entry) => entry.table === "stock_lots")?.filters)
      .toEqual(expect.arrayContaining([["eq", "owner_tenant_id", BUSINESS], ["eq", "disposition.line.venue_id", VENUE],
        ["eq", "disposition.line.receipt.venue_id", VENUE]]));
  });

  it("refuses a row from another venue or business", async () => {
    const wrongLot = lotRow();
    (wrongLot.disposition as { line: { venue_id: string } }).line.venue_id = OTHER_VENUE;
    const cases: Record<string, Record<string, unknown>> = {
      physical_stock_events: { ...pourRow(1, 100, 1), venue_id: OTHER_VENUE },
      stock_movements: { ...reversalRow(0), venue_id: OTHER_VENUE },
      stock_receipt_costs: { ...costRow(0, "1"), owner_tenant_id: OTHER_BUSINESS },
      stock_lots: wrongLot,
    };
    for (const [table, row] of Object.entries(cases)) {
      await expect(read({ tables: { [table]: [row] }, leaky: [table] }).result).rejects.toMatchObject({ code: "scope_mismatch" });
    }
  });

  it("reads on past short pages", async () => {
    const { result } = read({ pageCap: 2, tables: { physical_stock_events: [1, 2, 3, 4, 5].map((n) => pourRow(n, 100, n)) } });
    expect(await result).toMatchObject({ rows: [{ usageMl: 500 }] });
  });

  it("answers unavailable, with no figures, when any read passes its row limit", async () => {
    const many = (count: number, row: (n: number) => Record<string, unknown>) =>
      Array.from({ length: count }, (_, n) => ({ ...row(0), id: id(100_000 + n) }));
    const refused = { status: "unavailable", reason: "too_much_history" };
    const limits: VenueOptions[] = [
      { tables: { physical_stock_events: many(MAX_EVENTS + 1, () => pourRow(1, 1, 1)) } },
      { tables: { stock_receipt_costs: many(MAX_RECEIPT_ROWS + 1, () => costRow(0, "1")) } },
      { tables: { stock_movements: many(MAX_RECEIPT_ROWS + 1, () => reversalRow(5)) } },
      { tables: { physical_bottles: many(MAX_RECEIPT_ROWS + 1, () => bottleRow(1, id(8))) } },
      { rpc: () => ({ data: { ...stockPage({ [LOT]: 1 }), total: 10_001 }, error: null }) },
    ];
    for (const options of limits) {
      const answer = await read(options).result;
      expect(answer).toMatchObject(refused);
      expect(answer).not.toHaveProperty("rows");
    }
    expect(await read({ tables: { physical_stock_events: many(MAX_EVENTS, () => pourRow(1, 1, 1)) } }).result)
      .toMatchObject({ status: "available", rows: [{ usageMl: MAX_EVENTS }] });
  });

  it("answers unavailable when the full stock read, used without the summary, passes its row limit", async () => {
    const balances = Array.from({ length: 10_001 }, (_, n) => balanceRow(100_000 + n));
    const withoutSummary = (rows: Record<string, unknown>[]) => read({ rpc: () => ({ data: null, error: { code: "PGRST202" } }),
      tables: { pilot_stock_bottles: [], stock_balances: rows } }).result;
    expect(await withoutSummary([balanceRow(0)])).toMatchObject({ status: "available", rows: [{ onHand: { state: "known", ml: 750 } }] });
    expect(await withoutSummary(balances)).toMatchObject({ status: "unavailable", reason: "too_much_history" });
  });

  it("suggests a shorter period only when the period is what made the read too long", async () => {
    const events = Array.from({ length: MAX_EVENTS + 1 }, (_, n) => ({ ...pourRow(1, 1, 1), id: id(100_000 + n) }));
    const lots = Array.from({ length: MAX_RECEIPT_ROWS + 1 }, (_, n) => ({ ...lotRow(), id: id(100_000 + n) }));
    const asked = (tables: VenueOptions["tables"], days: 7 | 28) =>
      readPurchasingHistory(venueClient({ tables }).client, SCOPE, { days, includeCost: false, now: () => NOW });
    expect(await asked({ physical_stock_events: events }, 28)).toMatchObject({ reason: "too_much_history", shorterPeriodMayWork: true });
    expect(await asked({ physical_stock_events: events }, 7)).toMatchObject({ reason: "too_much_history", shorterPeriodMayWork: false });
    expect(await asked({ stock_lots: lots }, 28)).toMatchObject({ reason: "too_much_history", shorterPeriodMayWork: false });
  });

  it("says stock is unknown while bottles stand at a place that was switched off", async () => {
    // The lot arrived at the venue root and was moved to a room. The root keeps a zero balance; the room is off.
    const emptyRoot = () => ({ data: stockPage({ [LOT]: 0 }), error: null });
    const onHandWith = async (bottle: Record<string, unknown>) =>
      (await read({ rpc: emptyRoot, tables: { physical_bottles: [bottle] } }).result as { rows: unknown[] }).rows;
    for (const status of ["sealed", "open"]) {
      expect(await onHandWith(bottleRow(1, id(8), status)))
        .toMatchObject([{ usageMl: 280, onHand: { state: "unknown" }, daysOfSupply: { state: "stock_unknown" } }]);
    }
    for (const gone of [bottleRow(1, id(8), "closed"), { ...bottleRow(1, id(8)), retired: true }]) {
      expect(await onHandWith(gone)).toMatchObject([{ onHand: { state: "known", ml: 0 }, daysOfSupply: { state: "known", days: 0 } }]);
    }
  });

  it("says stock is unknown when a delivery that was taken back still shows stock", async () => {
    // Two deliveries, the first one taken back. Its balance or its open bottle contradicts that, so nothing is added up.
    const lots = [lotRow(0), lotRow(1)], back = [reversalRow(0)], second = id(101);
    const withStock = (packages: Record<string, number>, openMl?: number) => read({ rpc: () => ({ data: stockPage(packages, openMl), error: null }),
      tables: { stock_lots: lots, stock_movements: back, physical_bottles: [] } }).result;
    expect(await withStock({ [LOT]: 2, [second]: 3 })).toMatchObject({ rows: [{ onHand: { state: "unknown" } }] });
    expect(await withStock({ [LOT]: 0, [second]: 3 }, 400)).toMatchObject({ rows: [{ onHand: { state: "unknown" } }] });
    expect(await withStock({ [LOT]: 0, [second]: 3 })).toMatchObject({ rows: [{ onHand: { state: "known", sealedPackages: 3 } }] });
  });

  it("says stock is unknown while sealed bottles have no balance at their place", async () => {
    // The room is on, but the stock account that holds its balance is off: the bottles come back, their balance does not.
    const room = id(8), page = stockPage({ [LOT]: 0 });
    const withRows = (rows: Record<string, unknown>[]) => read({ rpc: () => ({ data: { ...page, rows, total: rows.length }, error: null }),
      tables: { physical_bottles: [bottleRow(1, room)] } }).result;
    expect(await withRows([...page.rows, sealedGroup(3, room)]))
      .toMatchObject({ rows: [{ usageMl: 280, onHand: { state: "unknown" }, daysOfSupply: { state: "stock_unknown" } }] });
    const balance = { ...page.rows[0], key: `1:${LOT}:${id(901)}`, account_id: id(901), custody_location_id: room, package_count: 3 };
    expect(await withRows([...page.rows, balance, sealedGroup(3, room)])).toMatchObject({ rows: [{ onHand: { state: "known", sealedPackages: 3 } }] });
  });

  it("finds a bottle at a switched-off place among more places than one request may name", async () => {
    const places = Array.from({ length: PLACES_PER_READ * 2 + 1 }, (_, n) => id(3000 + n * 2));
    const page = stockPage({ [LOT]: 1 });
    const rows = places.map((place, n) => ({ ...page.rows[0], key: `1:${LOT}:${id(5000 + n)}`, account_id: id(5000 + n), custody_location_id: place }));
    const rpc = () => ({ data: { ...page, rows, total: rows.length }, error: null });
    const seen = places.map((place, n) => bottleRow(n, place));
    const known = read({ rpc, tables: { physical_bottles: seen } });
    expect(await known.result).toMatchObject({ rows: [{ onHand: { state: "known", sealedPackages: places.length } }] });
    expect(known.venue.reads.filter((entry) => entry.table === "physical_bottles")).toHaveLength(3);
    // Before the first place, between two places of one request, between two requests, and after the last place.
    for (const hidden of [2999, 3001, 3000 + PLACES_PER_READ * 2 - 1, 3000 + PLACES_PER_READ * 4 + 1]) {
      expect(await read({ rpc, tables: { physical_bottles: [...seen, bottleRow(500, id(hidden))] } }).result)
        .toMatchObject({ rows: [{ onHand: { state: "unknown" } }] });
    }
  });

  it("refuses stock of another venue instead of calling it unknown", async () => {
    const page = stockPage({ [LOT]: 4 });
    const foreign = { ...page, rows: page.rows.map((row) => ({ ...row, venue_id: OTHER_VENUE })) };
    await expect(read({ rpc: () => ({ data: foreign, error: null }) }).result).rejects.toMatchObject({ code: "scope_mismatch" });
    await expect(read({ leaky: ["physical_bottles"], tables: { physical_bottles: [{ ...bottleRow(1), venue_id: OTHER_VENUE }] } }).result)
      .rejects.toMatchObject({ code: "scope_mismatch" });
  });

  it("keeps usage when only stock cannot be read, and says stock is unknown", async () => {
    const { result } = read({ rpc: () => ({ data: null, error: { code: "57014" } }) });
    expect(await result).toMatchObject({ status: "available",
      rows: [{ usageMl: 280, onHand: { state: "unknown" }, daysOfSupply: { state: "stock_unknown" } }] });
  });

  it("fails on a ledger read error or an unreadable row", async () => {
    for (const table of ["physical_stock_events", "stock_lots", "stock_movements", "stock_receipt_costs"]) {
      await expect(read({ errors: { [table]: { code: "57014" } } }).result).rejects.toMatchObject({ code: "read_unavailable" });
    }
    await expect(read({ tables: { physical_stock_events: [event(1, "pour", {}, { remainingMl: 1 }, 1)] } }).result)
      .rejects.toMatchObject({ code: "read_unavailable" });
    await expect(read({ tables: { stock_receipt_costs: [{ ...costRow(0, "1"), amount_minor: 1500 }] } }).result)
      .rejects.toMatchObject({ code: "read_unavailable" });
  });
});

describe("a write during the reads", () => {
  type Tables = Record<string, Record<string, unknown>[]>;
  /** Runs `write` when stock is read, which is after the ledger rows were read: the first time only, or every time. */
  function interrupted(write: (tables: Tables, time: number) => void, times = 1, options: VenueOptions = {}) {
    let stockReads = 0;
    const venue = read({ ...options, onRead: (table, tables) => {
      if (table === "pilot_stock_summary" && ++stockReads <= times) write(tables, stockReads);
    } });
    return { ...venue, stockReads: () => stockReads };
  }
  /** The first delivery is replaced: its reversal and the new lot are one write. */
  const replace = (tables: Tables, time: number) => {
    tables.stock_movements.push(reversalRow(time - 1));
    tables.stock_lots.push(lotRow(time, daysAgo(0), id(299 + time)));
    tables.stock_receipt_costs.push(costRow(time, "1600"));
  };
  const undoPour = (tables: Tables) => {
    tables.physical_stock_events.push(event(2, "undo", { remainingMl: 470 }, { remainingMl: 750 }, 0, id(1001)));
  };
  const twoLots = { rpc: () => ({ data: stockPage({ [LOT]: 0, [id(101)]: 4 }), error: null }) };

  it("reads again after a delivery was replaced, and shows the replacement", async () => {
    const { result, stockReads } = interrupted(replace, 1, twoLots);
    expect(await result).toMatchObject({ status: "available", historyStart: daysAgo(60),
      rows: [{ onHand: { state: "known", sealedPackages: 4 }, evidence: { receipts: 1 }, cost: { latest: { amountMinor: "1600" } } }] });
    expect(stockReads()).toBe(2);
  });

  it("reads again after a pour was undone, so the pour is not counted beside its own stock", async () => {
    const { result, stockReads } = interrupted(undoPour);
    expect(await result).toMatchObject({ status: "available", rows: [{ usageMl: 0, daysOfSupply: { state: "no_usage" }, evidence: { undone: 1 } }] });
    expect(stockReads()).toBe(2);
  });

  it("counts a pour recorded after the read started, which the stock already reflects", async () => {
    // 10 ms: a pour that lands just before the events are read. 5 s: a database clock that runs ahead.
    for (const lateMs of [10, 5000]) {
      const at = new Date(NOW.getTime() + lateMs).toISOString();
      let stockReads = 0;
      const { result } = read({ tables: { physical_stock_events: [] }, rpc: () => ({ data: stockPage({ [LOT]: 0 }, 600), error: null }),
        onRead: (table, tables) => {
          if (table === "physical_stock_events" && tables[table].length === 0) tables[table].push({ ...pourRow(1, 150, 0), occurred_at: at });
          if (table === "pilot_stock_summary") stockReads++;
        } });
      expect(await result).toMatchObject({ status: "available",
        window: { days: 28, start: new Date(Date.parse(at) - 28 * 86_400_000).toISOString(), end: at },
        rows: [{ usageMl: 150, asOf: at, windowEnd: at, onHand: { ml: 600 }, daysOfSupply: { state: "known", days: 112 }, evidence: { pours: 1 } }] });
      expect(stockReads).toBe(1);
    }
  });

  it("dates the answer no earlier than the newest delivery in it", async () => {
    const at = new Date(NOW.getTime() + 10).toISOString();
    const { result } = read({ ...twoLots, tables: { stock_lots: [lotRow(), lotRow(1, at)] } });
    expect(await result).toMatchObject({ status: "available", window: { end: at }, rows: [{ asOf: at, evidence: { receipts: 2 } }] });
  });

  it("reads again when a hidden bottle was moved into view between the two stock reads", async () => {
    let bottleReads = 0;
    const { result } = read({
      tables: { physical_bottles: [bottleRow(1, id(8))] },
      rpc: () => ({ data: stockPage({ [LOT]: bottleReads === 0 ? 0 : 1 }), error: null }),
      onRead: (table, tables) => {
        if (table !== "physical_bottles" || ++bottleReads > 1) return;
        tables.physical_bottles = [bottleRow(1)];
        tables.physical_stock_events.push(event(2, "move", {}, {}, 0));
      },
    });
    expect(await result).toMatchObject({ status: "available", rows: [{ onHand: { state: "known", ml: 750, sealedPackages: 1 } }] });
  });

  it("reads again when cost was hidden during the read and is back after it", async () => {
    let hidden: Record<string, unknown>[] | undefined;
    const { result } = read({ onRead: (table, tables) => {
      if (table !== "stock_receipt_costs") return;
      if (hidden === undefined) { hidden = tables[table]; tables[table] = []; } else tables[table] = hidden;
    } });
    expect(await result).toMatchObject({ status: "available", rows: [{ cost: { state: "no_comparison" } }] });
  });

  it("asks for the cost grant again before the repeat, and sends no cost query without it", async () => {
    const { venue, result, stockReads } = interrupted((tables) => {
      undoPour(tables);
      tables.scope_grants = [grant({ view_cost: false })];
    });
    expect(JSON.stringify(await result)).not.toMatch(/cost|currency|minor/i);
    expect(stockReads()).toBe(2);
    expect(venue.tablesRead().lastIndexOf("stock_receipt_costs")).toBeLessThan(venue.tablesRead().indexOf("scope_grants"));
  });

  it("answers unavailable, with no figures, when the records change both times", async () => {
    let n = 10;
    for (const write of [replace, (tables: Tables) => { tables.physical_stock_events.push(pourRow(n++, 100, 0)); }]) {
      const { result, stockReads } = interrupted(write, 2, twoLots);
      const answer = await result;
      expect(answer).toMatchObject({ status: "unavailable", reason: "records_changed" });
      expect(answer).not.toHaveProperty("rows");
      expect(stockReads()).toBe(2);
    }
  });

  it("answers unavailable when a record names a delivery that was not read", async () => {
    for (const options of [{ tables: { stock_movements: [reversalRow(9)] } }, twoLots] satisfies VenueOptions[]) {
      expect(await read(options).result).toMatchObject({ status: "unavailable", reason: "records_changed" });
    }
  });

  it("fails when the second look at the ledger fails", async () => {
    const errors: Record<string, unknown> = {};
    await expect(read({ errors, onRead: (table) => {
      if (table === "pilot_stock_summary") errors.stock_lots = { code: "57014" };
    } }).result).rejects.toMatchObject({ code: "read_unavailable" });
  });
});

describe("readCostAccess", () => {
  const access = (tables: VenueOptions["tables"], errors?: VenueOptions["errors"]) => readCostAccess(venueClient({ tables, errors }).client, SCOPE);

  it("needs one active covering grant with both catalog and cost", async () => {
    expect(await access({})).toBe(true);
    expect(await access({ scope_grants: [grant({ scope_kind: "business_all", venue_id: null })] })).toBe(true);
    expect(await access({ scope_grants: [grant({ view_cost: false }), grant({ id: id(21), can_view_catalog: false })] })).toBe(false);
    expect(await access({ scope_grants: [grant({ venue_id: OTHER_VENUE })] })).toBe(false);
    expect(await access({ scope_grants: [grant({ revoked_at: daysAgo(1) })] })).toBe(false);
    expect(await access({ actors: [{ id: SCOPE.actorId, disabled_at: daysAgo(1) }] })).toBe(false);
  });

  it("asks only for grants that cover this venue", async () => {
    const venue = venueClient();
    await readCostAccess(venue.client, SCOPE);
    expect(venue.reads.find((entry) => entry.table === "scope_grants")?.filters)
      .toContainEqual(["or", "", `scope_kind.eq.business_all,and(scope_kind.eq.venue,venue_id.eq.${VENUE})`]);
  });

  it("throws on a failed read instead of answering", async () => {
    for (const table of ["scope_grants", "actors", "tenants", "venues"]) {
      await expect(access({}, { [table]: { code: "57014" } })).rejects.toMatchObject({ code: "read_unavailable" });
    }
  });
});
