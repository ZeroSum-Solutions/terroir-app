import { beforeEach, describe, expect, it, vi } from "vitest";

import { UNSEEN_CHECK_MAX_PLACES, ToolRefusal, type ToolScope } from "@/domains/agents/tools";
import { BottleHistoryUnavailable, readBottleHistory } from "@/adapters/pilot/bottle-history";
import { readPhysicalStock } from "@/adapters/pilot/physical-stock";
import { readApprovedCatalog, ReceivingAdapterError, type ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { readReceiptHistory } from "@/adapters/pilot/receiving-history";
import { SUMMARY_MISSING } from "@/adapters/pilot/stock-query/stock-venue.test-helper";
import {
  BottleReadUnavailable, CatalogReadUnavailable, createAgentReadToolRegistry, createAgentToolPorts, ReceiptCostUnavailable,
} from "./index";
import { APPROVED_CATALOG_FALLBACK_LIMIT } from "./receiving-ports";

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
type Answer = { data: unknown; error: unknown; count?: number | null };
/**
 * A chainable stand-in for the caller's client. Each table answers with its fixed
 * result, or with the next of a list of results, one per query (the last repeats).
 * An answer's exact `count` defaults to its row count: a short page sets it higher.
 */
function stubClient(results: Record<string, Answer | Answer[]>) {
  const calls: Call[] = [];
  const served: Record<string, number> = {};
  const counted = (result: Answer): Answer => ({ count: Array.isArray(result.data) ? result.data.length : null, ...result });
  const answer = (table: string): Answer => {
    const result = results[table];
    if (!Array.isArray(result)) return counted(result ?? { data: null, error: { message: "unexpected table" } });
    const n = served[table] = (served[table] ?? 0) + 1;
    return counted(result[Math.min(n, result.length) - 1]);
  };
  // No stock summary function (before migration 0174): the stock port keeps the full read these tests pin.
  const client = { rpc: async () => ({ data: null, error: SUMMARY_MISSING }), from(table: string) {
    const query: Record<string, unknown> = {};
    for (const method of ["select", "eq", "in", "is", "or", "not", "order", "limit"]) {
      query[method] = (...args: unknown[]) => { calls.push([table, method, ...args]); return query; };
    }
    query.then = (resolve: (value: unknown) => unknown) => Promise.resolve(answer(table)).then(resolve);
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
    const context = { version: 1 as const, actor: { userId: id(10), memberId: id(11), role: "staff", capabilities: ["can_receive", "can_view_catalog"], grantRevision: "g" },
      place: { businessId: id(1), venueId: id(2), timezone: "UTC" }, screen: { route: "/pilot/stock" }, conversation: { id: "c", turn: 1 },
      limits: { maxToolCalls: 4, maxRows: 10, canSeeCost: false }, policyRevision: "p" };
    const result = await createAgentReadToolRegistry(stubClient({ physical_bottles: { data: [], error: null }, scope_grants: { data: [{ id: id(21) }], error: null } }).client, now)
      .run(context, "stock_on_hand", {});
    expect(result.data).toMatchObject({ totalsAtActivePlaces: { sealedPackages: 4, openBottles: 0 } });
    expect(result.data).not.toHaveProperty("uncountedBottles");
  });

  it("counts the live tracked bottles at places the stock read did not see, scoped to the venue and the wine, with no limit", async () => {
    const found = stubClient({ physical_bottles: { data: null, count: 3, error: null } });
    expect(await createAgentToolPorts(found.client, now).stock.countUnseenBottles(scope, { wineId: id(101) }, [id(402), id(401)])).toEqual({ count: 3 });
    expect(found.calls).toEqual([["physical_bottles", "select", "id", { count: "exact", head: true }], ["physical_bottles", "eq", "owner_tenant_id", id(1)],
      ["physical_bottles", "eq", "venue_id", id(2)], ["physical_bottles", "eq", "retired", false],
      ["physical_bottles", "in", "status", ["sealed", "open"]], ["physical_bottles", "eq", "wine_id", id(101)],
      ["physical_bottles", "not", "custody_location_id", "in", `(${id(401)},${id(402)})`]]);
    const none = stubClient({ physical_bottles: { data: null, count: 0, error: null } });
    expect(await createAgentToolPorts(none.client, now).stock.countUnseenBottles(scope, {}, [])).toEqual({ count: 0 });
    expect(none.calls.map((call) => call[1])).toEqual(["select", "eq", "eq", "eq", "in"]);
    for (const answer of [{ data: null, error: { message: "down" } }, { data: null, count: null, error: null }, { data: null, count: -1, error: null }, { data: null, count: 1.5, error: null }]) {
      const failing = stubClient({ physical_bottles: answer });
      await expect(createAgentToolPorts(failing.client, now).stock.countUnseenBottles(scope, {}, [])).rejects.toThrow("unseen_bottle_unavailable");
    }
    await expect(createAgentToolPorts(none.client, now).stock.countUnseenBottles(scope, {}, ["not-a-uuid"])).rejects.toThrow();
    await expect(createAgentToolPorts(none.client, now).stock.countUnseenBottles(scope, { wineId: "not-a-uuid" }, [])).rejects.toThrow();
  });

  it("sends the exclusion list up to the place ceiling, and above it answers a null count without a request", async () => {
    const places = (n: number) => Array.from({ length: n }, (_, i) => `00000000-0000-4000-8000-${String(10000 + i).padStart(12, "0")}`);
    const at = stubClient({ physical_bottles: { data: null, count: 0, error: null } });
    expect(await createAgentToolPorts(at.client, now).stock.countUnseenBottles(scope, {}, places(UNSEEN_CHECK_MAX_PLACES))).toEqual({ count: 0 });
    expect(at.calls.filter((call) => call[1] === "not")).toEqual([["physical_bottles", "not", "custody_location_id", "in",
      `(${places(UNSEEN_CHECK_MAX_PLACES).join(",")})`]]);
    const over = stubClient({ physical_bottles: { data: null, count: 0, error: null } });
    expect(await createAgentToolPorts(over.client, now).stock.countUnseenBottles(scope, {}, places(UNSEEN_CHECK_MAX_PLACES + 1))).toEqual({ count: null });
    expect(over.calls).toEqual([]);
  });

  it("maps receipt history and the catalog through the pilot scope", async () => {
    vi.mocked(readReceiptHistory).mockResolvedValue([{ receiptId: id(601), businessId: id(1), venueId: id(2), sourceRef: "INV-1",
      receivedAt: "2026-06-01T10:00:00.000Z", correctsReceiptId: null, packageId: id(201), packageCount: 6, packageVolumeMl: 750,
      producerName: "Producer 1", wineName: "Cuvee 1", vintageKind: "year", vintageYear: 2020, reversed: true,
      reversedAt: "2026-06-02T10:00:00.000Z", correctionEventId: id(1201) }]);
    vi.mocked(readApprovedCatalog).mockResolvedValue([{ approvalId: id(801), businessId: id(1), venueId: id(2), packageId: id(201),
      packageKind: "bottle", volumeMl: 750, releaseId: id(901), vintageKind: "year", vintageYear: 2020, wineId: id(101),
      wineName: "Cuvee 1", producerId: id(902), producerName: "Producer 1", countryCode: "FR" }]);
    const { client } = stubClient({});
    vi.spyOn(console, "error").mockImplementation(() => {});
    const note = { receiptId: id(601), correctedAt: "2026-06-02T10:00:00.000Z", reason: "Wrong wine", self: false, role: "manager",
      email: "person@example.test", replacedBy: null, countedPackages: 5, countKept: false };
    const answering = Object.assign(Object.create(client), { rpc: async () => ({ error: null,
      data: { version: 1, businessId: id(1), venueId: id(2), corrections: [note], carried: [] } }) });
    const told = await createAgentToolPorts(answering, now).receiving.readReceiptLines(scope, { receiptId: id(601) });
    expect(told.rows[0].correction).toEqual({ note: { reason: "Wrong wine", by: "manager", countedPackages: 5, countKept: false }, carriedPackages: null });
    expect(JSON.stringify(told)).not.toContain("person@example.test");
    const ports = createAgentToolPorts(client, now);
    const receipts = await ports.receiving.readReceiptLines(scope, { receiptId: id(601) });
    expect(vi.mocked(readReceiptHistory)).toHaveBeenCalledWith(client, { businessId: id(1), venueId: id(2) }, { receiptId: id(601) });
    expect(receipts.observedAt).toBe(NOW.toISOString());
    expect(receipts.rows[0]).toMatchObject({ receiptId: id(601), packageCount: 6, volumeMl: 750 });
    expect(receipts.rows[0]).toMatchObject({ reversed: true, reversedAt: "2026-06-02T10:00:00.000Z", correctionEventId: id(1201), correction: "unread" });
    const catalog = await ports.catalog.readPackage(scope, id(201));
    expect(vi.mocked(readApprovedCatalog)).toHaveBeenCalledWith(client, { businessId: id(1), venueId: id(2) }, id(201));
    expect(catalog[0]).toMatchObject({ approvalId: id(801), packageId: id(201), wineId: id(101), countryCode: "FR" });
  });
});

describe("catalog fallback listApproved", () => {
  const approval = (n: number) => ({
    approval_id: `00000000-0000-4000-8000-${String(8000 + n).padStart(12, "0")}`,
    business_id: id(1), venue_id: id(2), package_id: id(200 + n), package_kind: "bottle", volume_ml: 750,
    release_id: id(900 + n), vintage_kind: "year", vintage_year: 2020, wine_id: id(100 + n),
    wine_name: `Cuvee ${n}`, producer_id: id(902), producer_name: "Producer 1", country_code: "FR",
  });

  function catalogStub(allRows: ReturnType<typeof approval>[], rpcAnswer: Answer = { data: { approved: allRows.length, more: true, rows: [] }, error: null }) {
    const pages: { cursor: string; range: [number, number] }[] = [];
    const client = {
      rpc: async () => rpcAnswer,
      from(table: string) {
        if (table !== "pilot_v1_approved_catalog") throw new Error(`unexpected table ${table}`);
        let cursor = "";
        const query = {
          select: () => query,
          eq: () => query,
          gt: (_col: string, value: string) => { cursor = value; return query; },
          order: () => query,
          range: async (from: number, to: number) => {
            pages.push({ cursor, range: [from, to] });
            const slice = allRows.filter((row) => row.approval_id > cursor).slice(from, to + 1);
            return { data: slice, error: null };
          },
        };
        return query;
      },
    } as unknown as ReceivingDb;
    return { client, pages };
  }

  it("reads up to the fallback budget without calling the unbounded non-agent reader", async () => {
    vi.mocked(readApprovedCatalog).mockClear();
    const total = APPROVED_CATALOG_FALLBACK_LIMIT;
    const { client, pages } = catalogStub(Array.from({ length: total }, (_, i) => approval(i + 1)));
    const listed = await createAgentToolPorts(client, now).catalog.listApproved(scope);
    expect(listed).toHaveLength(total);
    expect(vi.mocked(readApprovedCatalog)).not.toHaveBeenCalled();
    // Two full pages of 1000, then one probe of 1 row (range [0, 0]) that returns empty.
    expect(pages.map((page) => page.range)).toEqual([[0, 999], [0, 999], [0, 0]]);
  });

  it("reads one extra row past the budget to detect overflow and refuses with a narrow-search error", async () => {
    const { client, pages } = catalogStub(Array.from({ length: APPROVED_CATALOG_FALLBACK_LIMIT + 500 }, (_, i) => approval(i + 1)));
    const read = createAgentToolPorts(client, now).catalog.listApproved(scope);
    await expect(read).rejects.toBeInstanceOf(ToolRefusal);
    await expect(read).rejects.toMatchObject({ code: "invalid_input", message: expect.stringMatching(/narrow/i) });
    expect(pages.map((page) => page.range)).toEqual([[0, 999], [0, 999], [0, 0]]);
  });

  it("propagates the narrow-search refusal through the tool registry when searchCandidates overflows", async () => {
    const { client, pages } = catalogStub(Array.from({ length: APPROVED_CATALOG_FALLBACK_LIMIT + 100 }, (_, i) => approval(i + 1)));
    const context = { version: 1 as const, actor: { userId: id(10), memberId: id(11), role: "staff", capabilities: ["can_view_catalog"], grantRevision: "g" },
      place: { businessId: id(1), venueId: id(2), timezone: "UTC" }, screen: { route: "/pilot/stock" }, conversation: { id: "c", turn: 1 },
      limits: { maxToolCalls: 4, maxRows: 10, canSeeCost: false }, policyRevision: "p" };
    const run = createAgentReadToolRegistry(client, now).run(context, "catalog_search", { query: "cuvee" });
    await expect(run).rejects.toBeInstanceOf(ToolRefusal);
    await expect(run).rejects.toMatchObject({ code: "invalid_input", message: expect.stringMatching(/narrow/i) });
    expect(pages).toHaveLength(3);
  });

  it("throws ReceivingAdapterError on database failure", async () => {
    const client = {
      from: () => {
        const query: Record<string, unknown> = {};
        for (const m of ["select", "eq", "gt", "order"]) query[m] = () => query;
        query.range = async () => ({ data: null, error: { code: "57014", message: "timeout" } });
        return query;
      },
    } as unknown as ReceivingDb;
    await expect(createAgentToolPorts(client, now).catalog.listApproved(scope)).rejects.toBeInstanceOf(ReceivingAdapterError);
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

  it("reads again when the history and the place disagree, and stamps the time the agreeing pair completed", async () => {
    vi.mocked(readBottleHistory).mockResolvedValue(history);
    let tick = 0;
    const clock = () => new Date(NOW.getTime() + 1000 * tick++);
    const moved = stubClient({ pilot_stock_bottles: [{ data: [{ ...stockRow, state_version: 4 }], error: null }, { data: [stockRow], error: null }] });
    const record = await createAgentToolPorts(moved.client, clock).bottles.readBottle(scope, id(501));
    expect(vi.mocked(readBottleHistory)).toHaveBeenCalledTimes(2);
    expect(record?.observedAt).toBe(new Date(NOW.getTime() + 1000 * (tick - 1)).toISOString());
    expect(record?.observedAt).not.toBe(observation.completedAt);
  });

  it("refuses after a second disagreement: a moved, retired or reappearing bottle", async () => {
    const cases: [typeof history, unknown[]][] = [
      [history, [{ ...stockRow, state_version: 4 }]],
      [{ ...history, retired: true }, [stockRow]],
      [history, [{ ...stockRow, remaining_ml: 300 }]],
    ];
    for (const [read, rows] of cases) {
      vi.mocked(readBottleHistory).mockReset();
      vi.mocked(readBottleHistory).mockResolvedValue(read);
      const stub = stubClient({ pilot_stock_bottles: { data: rows, error: null } });
      await expect(createAgentToolPorts(stub.client, now).bottles.readBottle(scope, id(501))).rejects.toThrow("bottle_read_inconsistent");
      expect(vi.mocked(readBottleHistory)).toHaveBeenCalledTimes(2);
    }
  });

  it("reports a non-retired bottle with no place row as placeUnavailable when two reads agree on its state", async () => {
    // An inactive location drops the bottle from the place view; its history is still readable.
    vi.mocked(readBottleHistory).mockResolvedValue(history);
    const { client } = stubClient({ pilot_stock_bottles: { data: [], error: null } });
    const record = await createAgentToolPorts(client, now).bottles.readBottle(scope, id(501));
    expect(record).toMatchObject({ retired: false, status: "open", remainingMl: 450, place: null, identity: null, placeUnavailable: true });
    expect(vi.mocked(readBottleHistory)).toHaveBeenCalledTimes(2);
  });

  it("still refuses a missing place row when the two history reads disagree on the bottle's state", async () => {
    const moved = { ...history, bottle: { ...physical, stateVersion: 4 } };
    vi.mocked(readBottleHistory).mockResolvedValueOnce(history).mockResolvedValueOnce(moved);
    const { client } = stubClient({ pilot_stock_bottles: { data: [], error: null } });
    await expect(createAgentToolPorts(client, now).bottles.readBottle(scope, id(501))).rejects.toThrow("bottle_read_inconsistent");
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
    receipt_id: id(601), receipt_line_id: null, component_kind: "product", amount_minor: "12345", currency: "EUR", basis: "line_total",
    normalization_status: "normalized", recorded_at: "2026-06-10T09:00:00+00:00", ...overrides });

  it("makes one bounded query keyed by the shown receipts", async () => {
    const { client, calls } = stubClient({ stock_receipt_costs: { data: [cost(1), cost(2, { amount_minor: null, normalization_status: "unresolved" })], error: null } });
    const result = await createAgentToolPorts(client, now).costs.readCosts(scope, [id(601), id(601)], 5);
    expect(calls).toEqual([
      ["stock_receipt_costs", "select", "id,owner_tenant_id,venue_id,receipt_id,receipt_line_id,component_kind,amount_minor::text,currency,basis,normalization_status,recorded_at",
        { count: "exact" }],
      ["stock_receipt_costs", "eq", "owner_tenant_id", id(1)], ["stock_receipt_costs", "eq", "venue_id", id(2)],
      ["stock_receipt_costs", "in", "receipt_id", [id(601)]], ["stock_receipt_costs", "order", "receipt_id"],
      ["stock_receipt_costs", "order", "id"], ["stock_receipt_costs", "limit", 6],
    ]);
    expect(result.truncated).toBe(false);
    expect(result.rows.map((row) => row.amountMinor)).toEqual(["12345", null]);
  });

  it("cuts at the limit and says so: a receipt cut part-way is not read in full", async () => {
    const { client } = stubClient({ stock_receipt_costs: { data: [cost(1), cost(2), cost(3)], count: 3, error: null } });
    const result = await createAgentToolPorts(client, now).costs.readCosts(scope, [id(601)], 2);
    expect(result).toMatchObject({ truncated: true, rows: [{ costId: id(701) }, { costId: id(702) }], completeReceiptIds: [] });
  });

  it("names the receipts read in full: those ordered before the first row left out", async () => {
    const rows = [cost(1), cost(2, { receipt_id: id(602) }), cost(3, { receipt_id: id(602) })];
    const { client } = stubClient({ stock_receipt_costs: { data: rows, count: 5, error: null } });
    const result = await createAgentToolPorts(client, now).costs.readCosts(scope, [id(603), id(602), id(601)], 2);
    expect(result).toMatchObject({ truncated: true, completeReceiptIds: [id(601)] });
    const all = stubClient({ stock_receipt_costs: { data: [cost(1)], error: null } });
    expect(await createAgentToolPorts(all.client, now).costs.readCosts(scope, [id(602), id(601)], 2))
      .toMatchObject({ truncated: false, completeReceiptIds: [id(602), id(601)] });
  });

  it("reads a short page as a cut: three receipts with one cost each, a server cap of two rows", async () => {
    // Rows still come in receipt order, so only receipts before the last row read are whole.
    const rows = [cost(1), cost(2, { receipt_id: id(602) })];
    for (const count of [3, null]) {
      const stub = stubClient({ stock_receipt_costs: { data: rows, count, error: null } });
      expect(await createAgentToolPorts(stub.client, now).costs.readCosts(scope, [id(601), id(602), id(603)], 50))
        .toMatchObject({ truncated: true, rows: [{ costId: id(701) }, { costId: id(702) }], completeReceiptIds: [id(601)] });
    }
    const none = stubClient({ stock_receipt_costs: { data: [], count: 3, error: null } });
    expect(await createAgentToolPorts(none.client, now).costs.readCosts(scope, [id(601)], 50))
      .toEqual({ rows: [], truncated: true, completeReceiptIds: [] });
  });

  it("refuses a page with more rows than its count or its limit", async () => {
    const rows = [cost(1), cost(2, { receipt_id: id(602) })];
    for (const [answer, limit] of [[{ data: rows, count: 1 }, 50], [{ data: [...rows, cost(3, { receipt_id: id(603) })], count: 9 }, 1]] as const) {
      const stub = stubClient({ stock_receipt_costs: { ...answer, error: null } });
      await expect(createAgentToolPorts(stub.client, now).costs.readCosts(scope, [id(601), id(602), id(603)], limit))
        .rejects.toThrow("receipt_cost_inconsistent");
    }
  });

  it("answers receiving_recent end to end over a short cost page: lines kept, costs marked partial", async () => {
    vi.mocked(readReceiptHistory).mockResolvedValue([601, 602, 603].map((n) => ({ receiptId: id(n), businessId: id(1), venueId: id(2),
      sourceRef: `INV-${n}`, receivedAt: "2026-06-10T10:00:00.000Z", correctsReceiptId: null, packageId: id(201), packageCount: 2,
      packageVolumeMl: 750, producerName: "Producer 1", wineName: "Cuvee 1", vintageKind: "year" as const, vintageYear: 2020,
      reversed: false, reversedAt: null, correctionEventId: null })));
    const rows = [cost(1), cost(2, { receipt_id: id(602) })];
    const { client } = stubClient({ stock_receipt_costs: { data: rows, count: 3, error: null } });
    const context = { version: 1 as const, actor: { userId: id(10), memberId: id(11), role: "owner", capabilities: ["can_view_catalog", "view_cost"],
      grantRevision: "g" }, place: { businessId: id(1), venueId: id(2), timezone: "UTC" }, screen: { route: "/pilot/receiving" },
      conversation: { id: "c", turn: 1 }, limits: { maxToolCalls: 4, maxRows: 50, canSeeCost: true }, policyRevision: "p" };
    const result = await createAgentReadToolRegistry(client, now).run(context, "receiving_recent", {});
    expect(result.truncated).toBe(true);
    expect(result.data).toMatchObject({ costCoverage: "partial", totals: { receipts: 3, packagesReceived: 6 } });
    const receipts = (result.data as { receipts: { receiptId: string; costs?: unknown[] }[] }).receipts;
    expect(receipts.filter((receipt) => receipt.costs !== undefined).map((receipt) => receipt.receiptId)).toEqual([id(601)]);
  });

  it("never queries for no receipts, and refuses errors and rows for other receipts", async () => {
    const empty = stubClient({});
    expect(await createAgentToolPorts(empty.client, now).costs.readCosts(scope, [], 5)).toEqual({ rows: [], truncated: false, completeReceiptIds: [] });
    expect(empty.calls).toEqual([]);
    const failing = stubClient({ stock_receipt_costs: { data: null, error: { message: "denied" } } });
    await expect(createAgentToolPorts(failing.client, now).costs.readCosts(scope, [id(601)], 5)).rejects.toBeInstanceOf(ReceiptCostUnavailable);
    const other = stubClient({ stock_receipt_costs: { data: [cost(1, { receipt_id: id(699) })], error: null } });
    await expect(createAgentToolPorts(other.client, now).costs.readCosts(scope, [id(601)], 5)).rejects.toThrow("receipt_cost_scope_mismatch");
  });

  it("carries a bigint amount past the safe-integer range intact, as text, and refuses anything else", async () => {
    const big = "9223372036854775807";
    const ok = stubClient({ stock_receipt_costs: { data: [cost(1, { amount_minor: big }), cost(2, { amount_minor: "-42" })], error: null } });
    expect((await createAgentToolPorts(ok.client, now).costs.readCosts(scope, [id(601)], 5)).rows.map((row) => row.amountMinor))
      .toEqual([big, "-42"]);
    for (const bad of [12345, "9223372036854775808", "1.5", "007", "1e3"]) {
      const stub = stubClient({ stock_receipt_costs: { data: [cost(1, { amount_minor: bad })], error: null } });
      await expect(createAgentToolPorts(stub.client, now).costs.readCosts(scope, [id(601)], 5)).rejects.toThrow("receipt_cost_unreadable");
    }
  });
});

describe("catalog port by wine", () => {
  const approval = (n: number, overrides: Record<string, unknown> = {}) => ({ approval_id: id(800 + n), business_id: id(1), venue_id: id(2),
    package_id: id(200 + n), package_kind: "bottle", volume_ml: 750, release_id: id(900 + n), vintage_kind: "year", vintage_year: 2020,
    wine_id: id(101), wine_name: "Cuvee 1", producer_id: id(902), producer_name: "Producer 1", country_code: "FR", ...overrides });

  it("makes one bounded, venue-scoped query for the wine", async () => {
    const { client, calls } = stubClient({ pilot_v1_approved_catalog: { data: [approval(1), approval(2), approval(3)], error: null } });
    const result = await createAgentToolPorts(client, now).catalog.readWine(scope, id(101).toUpperCase(), 2);
    expect(calls.filter(([, method]) => method !== "select")).toEqual([
      ["pilot_v1_approved_catalog", "eq", "business_id", id(1)], ["pilot_v1_approved_catalog", "eq", "venue_id", id(2)],
      ["pilot_v1_approved_catalog", "eq", "wine_id", id(101)], ["pilot_v1_approved_catalog", "order", "approval_id"],
      ["pilot_v1_approved_catalog", "limit", 3],
    ]);
    expect(result).toMatchObject({ truncated: true, rows: [{ approvalId: id(801), wineId: id(101), packageId: id(201), businessId: id(1) },
      { approvalId: id(802) }] });
  });

  it("asks for an exact count", async () => {
    const { client, calls } = stubClient({ pilot_v1_approved_catalog: { data: [approval(1)], error: null } });
    await createAgentToolPorts(client, now).catalog.readWine(scope, id(101), 99);
    expect(calls).toContainEqual(["pilot_v1_approved_catalog", "select", expect.any(String), { count: "exact" }]);
  });

  it("refuses a short page: three approvals, a server cap of two rows", async () => {
    const { client } = stubClient({ pilot_v1_approved_catalog: { data: [approval(1), approval(2)], count: 3, error: null } });
    const error = await createAgentToolPorts(client, now).catalog.readWine(scope, id(101), 99).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(CatalogReadUnavailable);
    expect(error).toMatchObject({ message: "catalog_wine_incomplete" });
    for (const count of [null, 1]) {
      const stub = stubClient({ pilot_v1_approved_catalog: { data: [approval(1), approval(2)], count, error: null } });
      await expect(createAgentToolPorts(stub.client, now).catalog.readWine(scope, id(101), 99)).rejects.toThrow("catalog_wine_incomplete");
    }
  });

  it("refuses errors, unreadable rows and rows for another wine", async () => {
    for (const [answer, reason] of [
      [{ data: null, error: { message: "denied" } }, "catalog_wine_unavailable"],
      [{ data: [{ ...approval(1), volume_ml: "x" }], error: null }, "catalog_wine_unreadable"],
      [{ data: [approval(1, { wine_id: id(199) })], error: null }, "catalog_wine_mismatch"],
    ] as const) {
      const stub = stubClient({ pilot_v1_approved_catalog: answer });
      const error = await createAgentToolPorts(stub.client, now).catalog.readWine(scope, id(101), 5).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(CatalogReadUnavailable);
      expect(error).toMatchObject({ message: reason });
    }
  });
});
