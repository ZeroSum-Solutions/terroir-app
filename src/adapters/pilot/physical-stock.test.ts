import { describe, expect, it, vi } from "vitest";
import { bottle, id, scope } from "@/domains/custody/fixtures.test-helper";
import type { ReceivingDb } from "./receiving-catalog";
import { readPhysicalStock, projectPhysicalStockRow } from "./physical-stock";

const row = () => ({ bottle_id: bottle.bottleId, owner_tenant_id: scope.tenantId, venue_id: scope.venueId,
  lot_id: bottle.lotId, wine_id: bottle.wineId, package_id: id(15), captured_capacity_ml: 750,
  remaining_ml: 400, state_version: 3, status: "open", custody_location_id: id(16), location_label: "Cool room · A5",
  identity_snapshot: { wine_id: bottle.wineId, package_id: id(15), producer_name: "Grower", wine_name: "Cuvée",
    vintage_kind: "year", vintage_year: 2021, volume_ml: 750, private_cost: 999 }, unit_cost: 999 });
describe("cost-free physical stock boundary", () => {
  it("preserves explicit bottle/location identity and removes arbitrary SQL/source fields", () => {
    const projected = projectPhysicalStockRow(row(), scope);
    expect(projected.bottle.bottleId).toBe(bottle.bottleId);
    expect(projected.locationLabel).toBe("Cool room · A5");
    expect(JSON.stringify(projected)).not.toMatch(/private_cost|unit_cost|999/);
  });
  it("refuses cross-scope rows, mismatched package associations, and impossible bottle volume", () => {
    expect(() => projectPhysicalStockRow({ ...row(), venue_id: id(99) }, scope)).toThrow("stock_scope_mismatch");
    expect(() => projectPhysicalStockRow({ ...row(), package_id: id(99) }, scope)).toThrow("stock_identity_mismatch");
    expect(() => projectPhysicalStockRow({ ...row(), remaining_ml: 751 }, scope)).toThrow();
  });
});

const lotRow = (lotId: string, locationId: string) => ({ lot_id: lotId, owner_tenant_id: scope.tenantId, venue_id: scope.venueId,
  package_count: 1, package_volume_ml: 750, materialized_count: 1, custody_location_id: locationId, location_label: "Place",
  identity_snapshot: row().identity_snapshot });
function balanceRow(view = lotRow(id(5), id(30))) {
  return { owner_tenant_id: scope.tenantId, lot_id: view.lot_id, account_id: view.custody_location_id, unit_kind: "package", quantity: view.package_count, posting_version: 1,
    account: { id: view.custody_location_id, owner_tenant_id: scope.tenantId, custody_location_id: view.custody_location_id,
      kind: "available_sealed", unit_kind: "package", active: true,
      location: { id: view.custody_location_id, tenant_id: scope.tenantId, venue_id: scope.venueId, name: view.location_label, active: true } },
    lot: { id: view.lot_id, owner_tenant_id: scope.tenantId, package_id: id(15), package_volume_ml: 750,
      disposition: { id: id(700), owner_tenant_id: scope.tenantId, receipt_line_id: id(701),
        line: { id: id(701), owner_tenant_id: scope.tenantId, venue_id: scope.venueId, received_package_id: id(15),
          package_volume_ml: 750, identity_snapshot: view.identity_snapshot, receipt_id: id(702),
          receipt: { id: id(702), owner_tenant_id: scope.tenantId, venue_id: scope.venueId } } } } };
}
function pagedClient(pages: unknown[][]) {
  // Each logical balance read replays `pages` from the start; keyset continuations advance through them.
  const calls: [string, string, ...unknown[]][] = []; let page = 0;
  return { calls, client: { from: (table: string) => {
    let keyset = false;
    const query: Record<string, unknown> = {};
    for (const method of ["select", "eq", "order", "range", "or", "gt", "gte", "in"]) query[method] = (...args: unknown[]) => { calls.push([table, method, ...args]); if (method === "or" || method === "gt") keyset = true; return query; };
    query.then = (resolve: (value: unknown) => unknown) => {
      if (table === "stock_balances" && !keyset) page = 0;
      const result = table === "stock_balances" ? (pages[page++] ?? []).map(value => "lot_id" in (value as object) && "package_count" in (value as object) ? balanceRow(value as ReturnType<typeof lotRow>) : value) : [];
      return Promise.resolve({ data: result, error: null }).then(resolve);
    };
    return query;
  } } as unknown as ReceivingDb };
}
describe("location-composite stock pagination", () => {
  it("keeps the next location of the final lot across a 1000-row page boundary with fresh exact scope", async () => {
    const first = Array.from({ length: 1000 }, (_, index) => lotRow(id(100 + Math.floor(index / 2)), id(30 + index % 2)));
    const second = lotRow(id(599), id(32)); const fixture = pagedClient([first, [second]]);
    const result = await readPhysicalStock(fixture.client, scope);
    expect(result.lots).toHaveLength(1001);
    expect(result.lots.at(-1)).toMatchObject({ lotId: id(599), custodyLocationId: id(32) });
    expect(result.lots.at(-1)?.postingVersion).toBe(1);
    expect(fixture.calls.filter(call => call[0] === "stock_balances" && call[1] === "order").map(call => call[2])).toEqual(["lot_id", "account_id", "lot_id", "account_id", "lot_id", "account_id", "lot_id", "account_id", "lot_id", "account_id", "lot_id", "account_id"]);
    expect(fixture.calls).toContainEqual(["stock_balances", "or", `lot_id.gt.${id(599)},and(lot_id.eq.${id(599)},account_id.gt.${id(31)})`]);
    const filters = fixture.calls.filter(call => call[0] === "stock_balances" && call[1] === "eq");
    expect(filters).toContainEqual(["stock_balances", "eq", "owner_tenant_id", scope.tenantId]);
    expect(filters).toContainEqual(["stock_balances", "eq", "account.location.venue_id", scope.venueId]);
    expect(filters).toContainEqual(["stock_balances", "eq", "lot.disposition.line.receipt.venue_id", scope.venueId]);
  });
  it("carries when each delivery arrived, and leaves out a date that is missing or can't be read", async () => {
    const dated = (lotId: string, received_at: string) => { const row = balanceRow(lotRow(lotId, id(30))), { disposition } = row.lot;
      return { ...row, lot: { ...row.lot, disposition: { ...disposition, line: { ...disposition.line, receipt: { ...disposition.line.receipt, received_at } } } } }; };
    const fixture = pagedClient([[dated(id(5), "2026-12-01T09:00:00.123456+00:00"), dated(id(6), "infinity"), lotRow(id(7), id(30))]]);
    const { lots } = await readPhysicalStock(fixture.client, scope);
    expect(lots.map(lot => "receivedAt" in lot ? lot.receivedAt : "left out")).toEqual(["2026-12-01T09:00:00.123456+00:00", "left out", "left out"]);
    const columns = fixture.calls.find(call => call[0] === "stock_balances" && call[1] === "select")![2];
    expect(columns).toMatch(/receipt:receipts![a-z_]+!inner\(id,owner_tenant_id,venue_id,received_at,corrects_receipt_id\)/);
  });
  /** One delivery whose receipt is a correction, and what each request for the receipt it corrects gets back. */
  function correctedDelivery(answer: (request: number) => Promise<{ data: unknown; error: unknown }>) {
    const source = balanceRow(), { disposition } = source.lot;
    const corrected = { ...source, lot: { ...source.lot, disposition: { ...disposition, line: { ...disposition.line,
      receipt: { ...disposition.line.receipt, received_at: "2026-12-05T09:00:00+00:00", corrects_receipt_id: id(710) } } } } };
    const fixture = pagedClient([[corrected]]), from = fixture.client.from.bind(fixture.client); let requests = 0;
    const query: Record<string, unknown> = {}; for (const method of ["select", "eq", "in", "order"]) query[method] = () => query;
    query.then = (resolve: (value: unknown) => unknown, reject: (error: unknown) => unknown) => answer(++requests).then(resolve, reject);
    return { from: (table: string) => table === "receipts" ? query : from(table as never) } as unknown as ReceivingDb;
  }
  const original = { id: id(710), owner_tenant_id: scope.tenantId, venue_id: scope.venueId, received_at: "2026-12-01T09:00:00+00:00", corrects_receipt_id: null };
  it("dates a corrected delivery from the receipt it corrects, not from the correction", async () => {
    const client = correctedDelivery(async () => ({ data: [original], error: null }));
    expect((await readPhysicalStock(client, scope)).lots[0].receivedAt).toBe("2026-12-01T09:00:00+00:00");
  });
  it.each([["every", Infinity], ["the first", 1]])("keeps the stock, with no date, when %s request for the corrected receipt fails", async (_which, failing) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const client = correctedDelivery(async request => request <= failing ? { data: null, error: { message: "unavailable" } } : { data: [original], error: null });
    const { lots } = await readPhysicalStock(client, scope); expect(lots).toHaveLength(1); expect(lots[0]).not.toHaveProperty("receivedAt"); log.mockRestore();
  });
  it("keeps the stock, with no date, when the corrected receipt never comes", async () => {
    vi.useFakeTimers(); const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      let lots: unknown[] | undefined; void readPhysicalStock(correctedDelivery(() => new Promise(() => {})), scope).then(stock => { lots = stock.lots; });
      await vi.advanceTimersByTimeAsync(3_000); expect(lots).toHaveLength(1); expect(lots![0]).not.toHaveProperty("receivedAt");
    } finally { vi.useRealTimers(); log.mockRestore(); }
  });
  it("still refuses a corrected receipt of another venue", async () => {
    const client = correctedDelivery(async () => ({ data: [{ ...original, venue_id: id(99) }], error: null }));
    await expect(readPhysicalStock(client, scope)).rejects.toThrow("stock_scope_mismatch");
  });
  it("refuses an invalid cursor before interpolating any filter", async () => {
    const first = Array.from({ length: 1000 }, () => lotRow(id(599), id(31)));
    first[999] = { ...first[999], custody_location_id: "bad),tenant.eq.other" };
    const fixture = pagedClient([first]);
    await expect(readPhysicalStock(fixture.client, scope)).rejects.toThrow();
    expect(fixture.calls.some(call => call[1] === "or")).toBe(false);
  });
  it("refuses a repeated last composite cursor instead of looping", async () => {
    const page = Array.from({ length: 1000 }, () => lotRow(id(599), id(31)));
    const fixture = pagedClient([page, page]);
    await expect(readPhysicalStock(fixture.client, scope)).rejects.toThrow("stock_cursor_invalid");
  });
});

/**
 * Only the bottle rows are re-read, so a bottle change (including a move, which bumps
 * state_version) is detected. A balance-only write during the multi-page balance read
 * (receive, reverse, count adjustment) is NOT detected; the output stays labelled "multiquery",
 * never a snapshot.
 */
describe("stock read consistency and row caps", () => {
  // Each entry is one complete logical bottle read (its keyset continuation page is empty).
  function scriptedBottleReads(reads: unknown[][], balances: unknown[][] = []) {
    let next = 0, nextBalance = 0;
    return { client: { from: (table: string) => {
      const query: Record<string, unknown> = {}; let keyset = false;
      for (const method of ["select", "eq", "order", "range", "or", "gt", "gte", "in"]) query[method] = () => { if (method === "gt" || method === "or") keyset = true; return query; };
      query.then = (resolve: (value: unknown) => unknown) => {
        const data = keyset ? [] : table === "pilot_stock_bottles" ? (reads[next++] ?? []) : table === "stock_balances" ? (balances[nextBalance++] ?? []) : [];
        return Promise.resolve({ data, error: null }).then(resolve);
      };
      return query;
    } } as unknown as ReceivingDb, reads: () => next, balanceReads: () => nextBalance };
  }
  const moved = (locationId: string, version: number) => ({ ...row(), custody_location_id: locationId, state_version: version });
  it("continues past a short first page so a hosted row cap below 1000 cannot truncate balances", async () => {
    const fixture = pagedClient([[lotRow(id(5), id(30))], [lotRow(id(6), id(30))]]);
    const result = await readPhysicalStock(fixture.client, scope);
    expect(result.lots.map(lot => lot.lotId)).toEqual([id(5), id(6)]);
  });
  it("detects the same bottle moving between reads even though the row count is unchanged", async () => {
    const fixture = scriptedBottleReads([[moved(id(16), 3)], [moved(id(17), 4)], [moved(id(16), 3)], [moved(id(17), 4)]]);
    await expect(readPhysicalStock(fixture.client, scope)).rejects.toThrow("stock_read_inconsistent");
    expect(fixture.reads()).toBe(4);
  });
  it("detects a version-only change with the same location and row count", async () => {
    const fixture = scriptedBottleReads([[moved(id(16), 3)], [moved(id(16), 4)], [moved(id(16), 3)], [moved(id(16), 4)]]);
    await expect(readPhysicalStock(fixture.client, scope)).rejects.toThrow("stock_read_inconsistent");
  });
  const stableBottles = [[row()], [row()], [row()], [row()]];
  const sealed = (count: number) => balanceRow({ ...lotRow(id(5), id(30)), package_count: count });
  it("detects a balance-only write between the repeated balance reads", async () => {
    const fixture = scriptedBottleReads(stableBottles, [[sealed(2)], [sealed(1)], [sealed(2)], [sealed(1)]]);
    await expect(readPhysicalStock(fixture.client, scope)).rejects.toThrow("stock_read_inconsistent");
    expect(fixture.balanceReads()).toBe(4);
  });
  it("retries after a balance-only write and returns the stable second attempt", async () => {
    const fixture = scriptedBottleReads(stableBottles, [[sealed(2)], [sealed(1)], [sealed(1)], [sealed(1)]]);
    const result = await readPhysicalStock(fixture.client, scope);
    expect(result.lots.map(lot => lot.packageCount)).toEqual([1]);
  });
  it("detects a balance that changed and reverted between reads through posting_version", async () => {
    const at = (version: number) => ({ ...sealed(2), posting_version: version });
    const fixture = scriptedBottleReads(stableBottles, [[at(1)], [at(3)], [at(1)], [at(3)]]);
    await expect(readPhysicalStock(fixture.client, scope)).rejects.toThrow("stock_read_inconsistent");
  });
  it("retries once and returns the consistent second attempt with its own bottle rows", async () => {
    const fixture = scriptedBottleReads([[moved(id(16), 3)], [moved(id(17), 4)], [moved(id(17), 4)], [moved(id(17), 4)]]);
    const result = await readPhysicalStock(fixture.client, scope);
    expect(fixture.reads()).toBe(4);
    expect(result.bottles).toHaveLength(1);
    expect(result.bottles[0]).toMatchObject({ custodyLocationId: id(17), bottle: { stateVersion: 4 } });
  });
});

describe("stock observation window", () => {
  it("dates the complete multiquery read and never invokes a stock writer", async () => {
    const fixture = pagedClient([[lotRow(id(5), id(30))]]);
    const times = [new Date("2026-10-14T12:00:00.000Z"), new Date("2026-10-14T12:00:03.000Z")];
    const result = await readPhysicalStock(fixture.client, scope, () => times.shift()!);
    expect(result.observation).toEqual({ startedAt: "2026-10-14T12:00:00.000Z", completedAt: "2026-10-14T12:00:03.000Z", consistency: "multiquery" });
    expect(fixture.calls.every(call => ["select", "eq", "order", "range", "or", "gt", "gte", "in"].includes(call[1]))).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/private_cost|unit_cost/);
  });
  it("fails on clock rollback rather than publishing a backward observation window", async () => {
    const fixture = pagedClient([]);
    const times = [new Date("2026-10-14T12:00:03.000Z"), new Date("2026-10-14T12:00:00.000Z")];
    await expect(readPhysicalStock(fixture.client, scope, () => times.shift()!)).rejects.toThrow();
  });
});


describe("actual persisted sealed-zero read path", () => {
  it("projects an existing zero balance using scoped active account/location and visible receipt lineage", async () => {
    const source = balanceRow({ ...lotRow(id(5), id(30)), package_count: 0 });
    const fixture = pagedClient([[source]]); const result = await readPhysicalStock(fixture.client, scope);
    expect(result.lots).toEqual([expect.objectContaining({ lotId: id(5), custodyLocationId: id(30), packageCount: 0, materializedCount: 0 })]);
    expect(fixture.calls).toContainEqual(["stock_balances", "gte", "quantity", 0]);
    for (const [column, value] of [["unit_kind", "package"], ["account.active", true], ["account.location.active", true],
      ["account.location.tenant_id", scope.tenantId], ["account.location.venue_id", scope.venueId], ["lot.disposition.line.venue_id", scope.venueId],
      ["lot.disposition.line.receipt.venue_id", scope.venueId]]) {
      expect(fixture.calls).toContainEqual(["stock_balances", "eq", column, value]);
    }
    expect(fixture.calls).toContainEqual(["stock_balances", "in", "account.kind", ["available_sealed", "opened_packages"]]);
    const select = fixture.calls.find(call => call[0] === "stock_balances" && call[1] === "select")![2] as string;
    for (const table of ["stock_accounts", "custody_locations", "stock_lots", "receipt_line_dispositions", "receipt_lines"]) expect(select).toContain(`${table}!inner`);
    expect(select).toContain("receipts!receipt_lines_receipt_id_owner_tenant_id_venue_id_fkey!inner");
    expect(select).not.toMatch(/cost|source_ref|stock_operations|money/); expect(JSON.stringify(result)).not.toContain("private_cost");
    expect((await readPhysicalStock(pagedClient([[]]).client, scope)).lots).toEqual([]);
  });
  it("rejects hidden/inactive/foreign or mismatched lineage instead of manufacturing a zero", async () => {
    const missing = { ...balanceRow(), account: null };
    const inactive = balanceRow(); inactive.account.active = false;
    const foreign = balanceRow(); foreign.lot.disposition.line.receipt.venue_id = id(99);
    const privateAccount = balanceRow(); privateAccount.account.kind = "external_receipt";
    const mismatched = balanceRow(); mismatched.lot.disposition.line.receipt_id = id(99);
    for (const source of [missing, inactive, foreign, privateAccount, mismatched]) await expect(readPhysicalStock(pagedClient([[source]]).client, scope)).rejects.toThrow();
  });
});
