import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { readCostAccess } from "./cost-access";
import { MAX_EVENTS, MAX_RECEIPT_ROWS } from "./ledger-rows";
import { readPurchasingHistory } from "./read-history";
import {
  BUSINESS, costRow, daysAgo, event, grant, id, LOT, lotRow, NOW, OTHER_BUSINESS, OTHER_VENUE, PACKAGE, pourRow, reversalRow, SCOPE,
  stockPage, VENUE, venueClient, type VenueOptions,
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

  it("throws on a failed read instead of answering", async () => {
    for (const table of ["scope_grants", "actors", "tenants", "venues"]) {
      await expect(access({}, { [table]: { code: "57014" } })).rejects.toMatchObject({ code: "read_unavailable" });
    }
  });
});
