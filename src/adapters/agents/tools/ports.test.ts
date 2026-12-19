import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ToolScope } from "@/domains/agents/tools";
import { BottleHistoryUnavailable, readBottleHistory } from "@/adapters/pilot/bottle-history";
import { readPhysicalStock } from "@/adapters/pilot/physical-stock";
import { readApprovedCatalog, type ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { readReceiptHistory } from "@/adapters/pilot/receiving-history";
import { BottleReadUnavailable, createAgentReadToolRegistry, createAgentToolPorts, ReceiptCostUnavailable } from "./index";

vi.mock("@/adapters/pilot/physical-stock", async (original) => ({ ...await original<object>(), readPhysicalStock: vi.fn() }));
vi.mock("@/adapters/pilot/bottle-history", async (original) => ({ ...await original<object>(), readBottleHistory: vi.fn() }));
vi.mock("@/adapters/pilot/receiving-history", () => ({ readReceiptHistory: vi.fn() }));
vi.mock("@/adapters/pilot/receiving-catalog", async (original) => ({ ...await original<object>(), readApprovedCatalog: vi.fn() }));

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const scope: ToolScope = { businessId: id(1), venueId: id(2), actorId: id(11), actorUserId: id(10) };
const custody = { actorId: id(11), tenantId: id(1), venueId: id(2) };
const NOW = new Date("2026-06-15T12:00:00.000Z");
const now = () => NOW;
const identity = { wineId: id(101), packageId: id(201), producerName: "Producer 1", wineName: "Cuvee 1",
  vintageKind: "year" as const, vintageYear: 2020, volumeMl: 750 };
const physical = { tenantId: id(1), venueId: id(2), bottleId: id(501), lotId: id(301), wineId: id(101),
  capturedCapacityMl: 750, remainingMl: 450, stateVersion: 3, status: "open" as const };
const observation = { startedAt: "2026-06-15T11:59:58.000Z", completedAt: "2026-06-15T11:59:59.000Z", consistency: "multiquery" as const };

type Call = [string, string, ...unknown[]];
/** A chainable stand-in for the caller's client. Each table answers with its fixed result. */
function stubClient(results: Record<string, { data: unknown; error: unknown }>) {
  const calls: Call[] = [];
  const client = { from(table: string) {
    const query: Record<string, unknown> = {};
    for (const method of ["select", "eq", "in", "order", "limit"]) {
      query[method] = (...args: unknown[]) => { calls.push([table, method, ...args]); return query; };
    }
    query.then = (resolve: (value: unknown) => unknown) =>
      Promise.resolve(results[table] ?? { data: null, error: { message: "unexpected table" } }).then(resolve);
    return query;
  } } as unknown as ReceivingDb;
  return { client, calls };
}

beforeEach(() => { vi.mocked(readBottleHistory).mockReset(); });

describe("agent tool ports over the pilot reads", () => {
  it("maps the tool scope to the custody scope and stock rows to port rows", async () => {
    vi.mocked(readPhysicalStock).mockResolvedValue({
      observation,
      lots: [{ lotId: id(301), tenantId: id(1), venueId: id(2), custodyLocationId: id(401), locationLabel: "Rack 1",
        packageCount: 4, packageVolumeMl: 750, materializedCount: 1, identity }],
      bottles: [{ bottle: physical, custodyLocationId: id(401), locationLabel: "Rack 1", identity }],
    });
    const { client } = stubClient({});
    const snapshot = await createAgentToolPorts(client, now).stock.readStock(scope);
    expect(vi.mocked(readPhysicalStock)).toHaveBeenCalledWith(client, custody, now);
    expect(snapshot).toEqual({
      observedAt: observation.completedAt,
      lots: [{ businessId: id(1), venueId: id(2), lotId: id(301), locationId: id(401), locationLabel: "Rack 1", packageCount: 4, identity }],
      bottles: [{ businessId: id(1), venueId: id(2), bottleId: id(501), lotId: id(301), locationId: id(401), locationLabel: "Rack 1",
        status: "open", remainingMl: 450, capacityMl: 750, identity }],
    });
  });

  it("wires a registry end to end over the caller's client", async () => {
    vi.mocked(readPhysicalStock).mockResolvedValue({ observation, bottles: [], lots: [{ lotId: id(301), tenantId: id(1), venueId: id(2),
      custodyLocationId: id(401), locationLabel: "Rack 1", packageCount: 4, packageVolumeMl: 750, materializedCount: 0, identity }] });
    const context = { version: 1 as const, actor: { userId: id(10), memberId: id(11), role: "staff", capabilities: ["catalog"], grantRevision: "g" },
      place: { businessId: id(1), venueId: id(2), timezone: "UTC" }, screen: { route: "/pilot/stock" }, conversation: { id: "c", turn: 1 },
      limits: { maxToolCalls: 4, maxRows: 10, canSeeCost: false }, policyRevision: "p" };
    const result = await createAgentReadToolRegistry(stubClient({}).client, now).run(context, "stock_on_hand", {});
    expect(result.data).toMatchObject({ totals: { sealedPackages: 4, openBottles: 0 } });
  });

  it("maps receipt history and the catalog through the pilot scope", async () => {
    vi.mocked(readReceiptHistory).mockResolvedValue([{ receiptId: id(601), businessId: id(1), venueId: id(2), sourceRef: "INV-1",
      receivedAt: "2026-06-01T10:00:00.000Z", correctsReceiptId: null, packageId: id(201), packageCount: 6, packageVolumeMl: 750,
      producerName: "Producer 1", wineName: "Cuvee 1", vintageKind: "year", vintageYear: 2020, reversed: false, reversedAt: null, correctionEventId: null }]);
    vi.mocked(readApprovedCatalog).mockResolvedValue([{ approvalId: id(801), businessId: id(1), venueId: id(2), packageId: id(201),
      packageKind: "bottle", volumeMl: 750, releaseId: id(901), vintageKind: "year", vintageYear: 2020, wineId: id(101),
      wineName: "Cuvee 1", producerId: id(902), producerName: "Producer 1", countryCode: "FR" }]);
    const { client } = stubClient({});
    const ports = createAgentToolPorts(client, now);
    const receipts = await ports.receiving.readReceiptLines(scope);
    expect(vi.mocked(readReceiptHistory)).toHaveBeenCalledWith(client, { businessId: id(1), venueId: id(2) });
    expect(receipts.observedAt).toBe(NOW.toISOString());
    expect(receipts.rows[0]).toMatchObject({ receiptId: id(601), packageCount: 6, volumeMl: 750 });
    expect(receipts.rows[0]).not.toHaveProperty("correctionEventId");
    const catalog = await ports.catalog.readPackage(scope, id(201));
    expect(vi.mocked(readApprovedCatalog)).toHaveBeenCalledWith(client, { businessId: id(1), venueId: id(2) }, id(201));
    expect(catalog[0]).toMatchObject({ approvalId: id(801), packageId: id(201), wineId: id(101), countryCode: "FR" });
  });
});

describe("bottle port", () => {
  const history = { version: 1 as const, actorUserId: id(10), scope: custody, bottle: physical, retired: false, canService: true, observation,
    events: [{ eventId: id(1001), operationKey: id(1101), bottleId: id(501), lotId: id(301), custodyLocationId: id(401), actorRef: id(11),
      kind: "pour" as const, occurredAt: "2026-06-02T18:00:00.000Z", recordedAt: "2026-06-02T18:00:01.000Z",
      before: { ...physical, remainingMl: 600, stateVersion: 2 }, after: physical, reversesEventId: null }] };
  const stockRow = { bottle_id: id(501), owner_tenant_id: id(1), venue_id: id(2), lot_id: id(301), wine_id: id(101), package_id: id(201),
    captured_capacity_ml: 750, remaining_ml: 450, state_version: 3, status: "open", custody_location_id: id(401), location_label: "Rack 1",
    identity_snapshot: { wine_id: id(101), package_id: id(201), producer_name: "Producer 1", wine_name: "Cuvee 1",
      vintage_kind: "year", vintage_year: 2020, volume_ml: 750 } };

  it("reads history through the existing reader and the place from one scoped row", async () => {
    vi.mocked(readBottleHistory).mockResolvedValue(history);
    const { client, calls } = stubClient({ pilot_stock_bottles: { data: [stockRow], error: null } });
    const record = await createAgentToolPorts(client, now).bottles.readBottle(scope, id(501));
    expect(vi.mocked(readBottleHistory)).toHaveBeenCalledWith(client, id(10), custody, id(501), now);
    expect(calls).toEqual(expect.arrayContaining([["pilot_stock_bottles", "eq", "owner_tenant_id", id(1)],
      ["pilot_stock_bottles", "eq", "venue_id", id(2)], ["pilot_stock_bottles", "eq", "bottle_id", id(501)], ["pilot_stock_bottles", "limit", 2]]));
    expect(record).toMatchObject({ bottleId: id(501), remainingMl: 450, place: { locationId: id(401), label: "Rack 1" }, identity,
      events: [{ eventId: id(1001), kind: "pour", beforeMl: 600, afterMl: 450, statusAfter: "open", locationId: id(401) }] });
  });

  it("gives a retired bottle no place", async () => {
    vi.mocked(readBottleHistory).mockResolvedValue({ ...history, retired: true });
    const { client } = stubClient({ pilot_stock_bottles: { data: [], error: null } });
    expect(await createAgentToolPorts(client, now).bottles.readBottle(scope, id(501))).toMatchObject({ retired: true, place: null, identity: null });
  });

  it("returns null only when the bottle does not exist in scope", async () => {
    vi.mocked(readBottleHistory).mockImplementation(async () => { throw new BottleHistoryUnavailable("history_bottle_unavailable"); });
    const missing = stubClient({ physical_bottles: { data: [], error: null } });
    expect(await createAgentToolPorts(missing.client, now).bottles.readBottle(scope, id(599))).toBeNull();
    expect(missing.calls).toEqual(expect.arrayContaining([["physical_bottles", "eq", "owner_tenant_id", id(1)], ["physical_bottles", "eq", "venue_id", id(2)]]));
    const present = stubClient({ physical_bottles: { data: [{ id: id(599) }], error: null } });
    await expect(createAgentToolPorts(present.client, now).bottles.readBottle(scope, id(599))).rejects.toBeInstanceOf(BottleHistoryUnavailable);
    const failing = stubClient({ physical_bottles: { data: null, error: { message: "down" } } });
    await expect(createAgentToolPorts(failing.client, now).bottles.readBottle(scope, id(599))).rejects.toBeInstanceOf(BottleReadUnavailable);
  });

  it("refuses a place read that does not match", async () => {
    vi.mocked(readBottleHistory).mockResolvedValue(history);
    const twice = stubClient({ pilot_stock_bottles: { data: [stockRow, stockRow], error: null } });
    await expect(createAgentToolPorts(twice.client, now).bottles.readBottle(scope, id(501))).rejects.toBeInstanceOf(BottleReadUnavailable);
    const foreign = stubClient({ pilot_stock_bottles: { data: [{ ...stockRow, venue_id: id(902) }], error: null } });
    await expect(createAgentToolPorts(foreign.client, now).bottles.readBottle(scope, id(501))).rejects.toThrow("stock_scope_mismatch");
  });
});

describe("receipt cost port", () => {
  const cost = (n: number, overrides: Record<string, unknown> = {}) => ({ id: id(700 + n), owner_tenant_id: id(1), venue_id: id(2),
    receipt_id: id(601), receipt_line_id: null, component_kind: "product", amount_minor: 12345, currency: "EUR", basis: "line_total",
    normalization_status: "normalized", recorded_at: "2026-06-10T09:00:00+00:00", ...overrides });

  it("makes one bounded query keyed by the shown receipts", async () => {
    const { client, calls } = stubClient({ stock_receipt_costs: { data: [cost(1), cost(2, { amount_minor: null, normalization_status: "unresolved" })], error: null } });
    const result = await createAgentToolPorts(client, now).costs.readCosts(scope, [id(601), id(601)], 5);
    expect(calls).toEqual([
      ["stock_receipt_costs", "select", "id,owner_tenant_id,venue_id,receipt_id,receipt_line_id,component_kind,amount_minor,currency,basis,normalization_status,recorded_at"],
      ["stock_receipt_costs", "eq", "owner_tenant_id", id(1)], ["stock_receipt_costs", "eq", "venue_id", id(2)],
      ["stock_receipt_costs", "in", "receipt_id", [id(601)]], ["stock_receipt_costs", "order", "receipt_id"],
      ["stock_receipt_costs", "order", "id"], ["stock_receipt_costs", "limit", 6],
    ]);
    expect(result.truncated).toBe(false);
    expect(result.rows.map((row) => row.amountMinor)).toEqual(["12345", null]);
  });

  it("cuts at the limit and says so", async () => {
    const { client } = stubClient({ stock_receipt_costs: { data: [cost(1), cost(2), cost(3)], error: null } });
    const result = await createAgentToolPorts(client, now).costs.readCosts(scope, [id(601)], 2);
    expect(result).toMatchObject({ truncated: true, rows: [{ costId: id(701) }, { costId: id(702) }] });
  });

  it("never queries for no receipts, and refuses errors and rows for other receipts", async () => {
    const empty = stubClient({});
    expect(await createAgentToolPorts(empty.client, now).costs.readCosts(scope, [], 5)).toEqual({ rows: [], truncated: false });
    expect(empty.calls).toEqual([]);
    const failing = stubClient({ stock_receipt_costs: { data: null, error: { message: "denied" } } });
    await expect(createAgentToolPorts(failing.client, now).costs.readCosts(scope, [id(601)], 5)).rejects.toBeInstanceOf(ReceiptCostUnavailable);
    const other = stubClient({ stock_receipt_costs: { data: [cost(1, { receipt_id: id(699) })], error: null } });
    await expect(createAgentToolPorts(other.client, now).costs.readCosts(scope, [id(601)], 5)).rejects.toThrow("receipt_cost_scope_mismatch");
  });
});
