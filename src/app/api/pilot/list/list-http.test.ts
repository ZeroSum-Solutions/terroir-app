// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ACTOR, BUSINESS, costRow, daysAgo, grant, id, lotRow, NOW, OTHER_VENUE, PACKAGE, reversalRow, USER, VENUE, venueClient, type VenueOptions } from "@/adapters/pilot/purchasing/venue.fixtures.test-helper";
import { MAX_RECEIPT_ROWS } from "@/adapters/pilot/purchasing/ledger-rows";
import { listGet, listPost, marginsGet, pricesGet, pricesPost } from "./list-http";

const mock = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: mock.create }));
beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const APPROVAL = id(41);
const wine = { packageId: PACKAGE, producer: "Producer", wine: "Cuvee", vintageKind: "year", vintageYear: 2020, packageKind: "bottle", volumeMl: 750 };
const list = { version: 1, businessId: BUSINESS, venueId: VENUE, view: "listed", canEdit: true, total: 1, wines: [{ ...wine, approvalId: APPROVAL, removedAt: null, replacedBy: null, replaces: null }], nextCursor: null };
const price = (serving: "bottle" | "glass", pourMl: number | null, amountMinor: string) => ({ packageId: PACKAGE, serving, pourMl, newestPriceId: null, next: null,
  current: { priceId: id(50 + (pourMl ?? 0)), amountMinor, currency: "USD", taxBasis: "before_tax", from: daysAgo(3) } });
const prices = { version: 1, businessId: BUSINESS, venueId: VENUE, currency: "USD", timeZone: "Europe/Paris", canEdit: true, readAt: daysAgo(0), prices: [price("bottle", null, "5000"), price("glass", 150, "1200")] };
const refused = (code: string, message: string) => ({ data: null, error: { code, message } });

/** The wine as the view of listed wines shows it. */
const onList = (more: Record<string, unknown> = {}) => ({ id: id(70), approval_id: APPROVAL, business_id: BUSINESS, venue_id: VENUE, package_id: PACKAGE, package_kind: "bottle", volume_ml: 750,
  vintage_kind: "year", vintage_year: 2020, wine_name: "Cuvee", producer_name: "Producer", ...more });
type Answers = Record<string, { data: unknown; error: unknown } | ((args: Record<string, unknown>, calls: number) => unknown)>;
function session(rpc: Answers = {}, options: VenueOptions = {}) {
  const venue = venueClient({ ...options, tables: { pilot_v1_approved_catalog: [onList()], ...options.tables } });
  const answers: Answers = { pilot_read_wine_list: { data: list, error: null }, pilot_read_wine_prices: { data: prices, error: null }, ...rpc };
  const call = vi.fn(async (name: string, args: Record<string, unknown>) => {
    const answer = answers[name] ?? refused("42883", "missing");
    return typeof answer === "function" ? { data: answer(args, call.mock.calls.filter(([other]) => other === name).length), error: null } : answer;
  });
  mock.create.mockResolvedValue({ from: (venue.client as unknown as { from: unknown }).from, auth: venue.client.auth, rpc: call });
  return { venue, call };
}
const SELECTED = `businessId=${BUSINESS}&venueId=${VENUE}`;
const get = (path: string, query = "") => new Request(`http://localhost/api/pilot/list${path}?${SELECTED}${query}`);
const post = (path: string, body: unknown) => new Request(`http://localhost/api/pilot/list${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const keysOf = (value: unknown): string[] => Array.isArray(value) ? value.flatMap(keysOf)
  : value && typeof value === "object" ? Object.entries(value).flatMap(([key, inner]) => [key, ...keysOf(inner)]) : [];

describe("reading the list and its prices", () => {
  it("answers one page with its prices, names no cost and reads none", async () => {
    const { venue, call } = session();
    const response = await listGet(get("", "&search=cuv"));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = await response.json();
    expect(body).toMatchObject({ accountId: USER, businessName: "Business", venueName: "Venue", canSeeMargin: true, list: { total: 1 } });
    expect(keysOf(body).filter((key) => /cost|profit|percent/i.test(key))).toEqual([]);
    expect(venue.tablesRead()).not.toContain("stock_receipt_costs");
    expect(call).toHaveBeenCalledWith("pilot_read_wine_list", { p_business_id: BUSINESS, p_venue_id: VENUE, p_view: "listed", p_search: "cuv", p_after: null, p_limit: 50 });
    expect(call).toHaveBeenCalledWith("pilot_read_wine_prices", { p_business_id: BUSINESS, p_venue_id: VENUE, p_package_ids: [PACKAGE], p_off_list: false });
  });

  it("passes on times to the microsecond, in prices and margins", async () => {
    const micros = "2026-12-01T12:00:00.123456Z", exact = { ...prices, readAt: micros, prices: [{ ...price("bottle", null, "5000"), current: { ...price("bottle", null, "5000").current, from: micros } }] };
    session({ pilot_read_wine_prices: { data: exact, error: null } });
    expect((await (await listGet(get(""))).json()).prices).toEqual({ ...exact, accountId: undefined });
    expect((await (await marginsGet(get("/margins", `&packageIds=${PACKAGE}`))).json()).rows[0]).toMatchObject({ priceFrom: micros, margin: { state: "known" } });
  });

  it("does not offer margins without the cost grant", async () => {
    session({}, { tables: { scope_grants: [grant({ view_cost: false })] } });
    expect(await (await listGet(get(""))).json()).toMatchObject({ canSeeMargin: false });
  });

  it("refuses an unknown, repeated or malformed query before any function call", async () => {
    for (const query of ["&view=all", "&cost=1", "&search=a&search=b", "&after=x", `&search=${"a".repeat(201)}`]) {
      const { call } = session();
      expect((await listGet(get("", query))).status).toBe(400);
      expect(call).not.toHaveBeenCalled();
    }
    for (const query of ["", "&packageIds=", "&packageIds=x", `&packageIds=${Array(201).fill(PACKAGE).join(",")}`]) {
      const { call } = session();
      expect((await pricesGet(get("/prices", query))).status).toBe(400);
      expect(call).not.toHaveBeenCalled();
    }
  });

  it("denies another venue, a missing grant and access that ended during the read", async () => {
    session();
    expect((await listGet(new Request(`http://localhost/api/pilot/list?businessId=${BUSINESS}&venueId=${OTHER_VENUE}`))).status).toBe(403);
    session({}, { tables: { scope_grants: [] } });
    expect((await pricesGet(get("/prices", `&packageIds=${PACKAGE}`))).status).toBe(403);
    let reads = 0;
    const { venue } = session({}, { onRead: (table, tables) => { if (table === "scope_grants" && (reads += 1) > 2) tables.scope_grants = [grant({ revoked_at: daysAgo(0) })]; } });
    const response = await listGet(get(""));
    expect(venue.tablesRead()).toContain("scope_grants");
    expect(response.status).toBe(403);
    expect(Object.keys(await response.json())).toEqual(["message"]);
  });

  it("reads the page again when a wine leaves the list before its price is read, and never shows it without a price", async () => {
    const empty = { ...prices, prices: [] }, gone = (tables: Record<string, unknown[]>) => { tables.pilot_v1_approved_catalog = []; };
    const once = session({ pilot_read_wine_prices: () => { gone(once.venue.tables); return empty; }, pilot_read_wine_list: (_, calls) => calls === 1 ? list : { ...list, total: 0, wines: [] } });
    const response = await listGet(get(""));
    expect([response.status, (await response.json()).list]).toEqual([200, { ...list, total: 0, wines: [] }]);
    // Removed and put back in between: the row carries the old approval.
    const back = session({ pilot_read_wine_prices: (_, calls) => { if (calls === 1) back.venue.tables.pilot_v1_approved_catalog = [onList({ approval_id: id(42) })]; return calls === 1 ? empty : prices; },
      pilot_read_wine_list: (_, calls) => calls === 1 ? list : { ...list, wines: [{ ...list.wines[0], approvalId: id(42) }] } });
    expect(await (await listGet(get(""))).json()).toMatchObject({ list: { wines: [{ approvalId: id(42) }] }, prices: { prices: prices.prices } });
    const moving = session({ pilot_read_wine_prices: { data: empty, error: null } }, { tables: { pilot_v1_approved_catalog: [] } });
    expect((await listGet(get(""))).status).toBe(503);
    expect(moving.call.mock.calls.filter(([name]) => name === "pilot_read_wine_list")).toHaveLength(3);
  });

  it("passes on the owner-only refusal and fails closed on an unreadable answer", async () => {
    session({ pilot_read_wine_list: refused("42501", "SETUP_NOT_OWNER") });
    const response = await listGet(get("", "&view=removed"));
    expect([response.status, (await response.json()).code]).toEqual([403, "SETUP_NOT_OWNER"]);
    session({ pilot_read_wine_prices: { data: { ...prices, cost: "1500" }, error: null } });
    expect((await listGet(get(""))).status).toBe(503);
  });
});

describe("what only an owner may read", () => {
  const LISTED = `&packageIds=${PACKAGE}`;
  const planned = { ...prices, prices: [{ ...price("bottle", null, "5000"), newestPriceId: id(60), next: { ...price("bottle", null, "7777").current, priceId: id(60), from: "2027-01-01T00:00:00.000Z" } }] };

  it("is asked for once more, last, and withheld when the caller is no longer an owner", async () => {
    for (const [handler, path, more] of [[listGet, "", ""], [listGet, "", "&view=removed"], [pricesGet, "/prices", LISTED]] as const) {
      const { call } = session({ pilot_read_wine_prices: (args) => (args.p_package_ids as string[]).length === 0 ? { ...planned, canEdit: false, prices: [] } : planned,
        pilot_read_wine_list: (args) => ({ ...list, view: args.p_view }) });
      const response = await handler(get(path, more));
      expect(response.status).toBe(403);
      expect(JSON.stringify(await response.json())).not.toMatch(/7777|Cuvee/);
      expect(call.mock.calls.at(-1)).toEqual(["pilot_read_wine_prices", { p_business_id: BUSINESS, p_venue_id: VENUE, p_package_ids: [], p_off_list: false }]);
    }
  });

  it("is withheld when only one of the two reads was an owner's", async () => {
    for (const [listOwner, pricesOwner] of [[true, false], [false, true]]) {
      const { call } = session({ pilot_read_wine_list: { data: { ...list, canEdit: listOwner }, error: null },
        pilot_read_wine_prices: (args) => (args.p_package_ids as string[]).length === 0 ? { ...prices, canEdit: false, prices: [] } : { ...(pricesOwner ? planned : prices), canEdit: pricesOwner } });
      const response = await listGet(get(""));
      expect(response.status).toBe(403);
      expect(Object.keys(await response.json())).toEqual(["message"]);
      expect(call.mock.calls.at(-1)?.[1]).toMatchObject({ p_package_ids: [] });
    }
  });

  it("goes to an owner with planned prices", async () => {
    session({ pilot_read_wine_prices: { data: planned, error: null } });
    const response = await pricesGet(get("/prices", LISTED));
    expect([response.status, await response.json()]).toEqual([200, { accountId: USER, ...planned }]);
  });

  // Which wines are on the list is decided in the database (0184, wine_list_guards.test.sql): here only what is asked.
  it("asks for wines off the list only when an owner's page names them, never for the list or margins", async () => {
    for (const [handler, path, more, offList] of [[pricesGet, "/prices", LISTED, false], [pricesGet, "/prices", `${LISTED}&offList=yes`, true], [marginsGet, "/margins", LISTED, false], [listGet, "", "&view=removed", false]] as const) {
      const { call } = session({ pilot_read_wine_list: (args) => ({ ...list, view: args.p_view }) });
      expect((await handler(get(path, more))).status).toBe(200);
      const [first] = call.mock.calls.filter(([name]) => name === "pilot_read_wine_prices");
      expect(first[1]).toEqual({ p_business_id: BUSINESS, p_venue_id: VENUE, p_package_ids: [PACKAGE], p_off_list: offList });
    }
    for (const [handler, path, more] of [[pricesGet, "/prices", "&offList=1"], [marginsGet, "/margins", "&offList=yes"]] as const) {
      session();
      expect((await handler(get(path, `${LISTED}${more}`))).status).toBe(400);
    }
  });

  it("passes on the refusal of anyone else who asks for wines off the list", async () => {
    session({ pilot_read_wine_prices: refused("42501", "SETUP_NOT_OWNER") });
    const response = await pricesGet(get("/prices", `${LISTED}&offList=yes`));
    expect([response.status, (await response.json()).code]).toEqual([403, "SETUP_NOT_OWNER"]);
  });

  it("asks another reader no owner question", async () => {
    const { call } = session({ pilot_read_wine_prices: { data: { ...prices, canEdit: false }, error: null } });
    expect((await pricesGet(get("/prices", LISTED))).status).toBe(200);
    expect(call).toHaveBeenCalledTimes(1);
  });

  it("is never answered for another venue than the one asked for", async () => {
    session({ pilot_read_wine_prices: { data: { ...prices, venueId: OTHER_VENUE }, error: null } });
    expect((await pricesGet(get("/prices", LISTED))).status).toBe(503);
    session({ pilot_read_wine_list: { data: { ...list, venueId: OTHER_VENUE }, error: null } });
    expect((await listGet(get(""))).status).toBe(503);
  });

  it("reads an address in capitals as the same business, venue and wine", async () => {
    const business = "abcdef00-0000-4000-8000-000000000003", venueId = "abcdef00-0000-4000-8000-000000000004", packageId = "abcdef00-0000-4000-8000-000000000001";
    const { call } = session({ pilot_read_wine_prices: { data: { ...prices, businessId: business, venueId, prices: [] }, error: null } }, { tables: {
      scope_grants: [grant({ tenant_id: business, venue_id: venueId })], tenants: [{ id: business, name: "Business", kind: "business", archived_at: null }],
      venues: [{ id: venueId, business_id: business, name: "Venue", archived_at: null }] } });
    const response = await pricesGet(new Request(`http://localhost/api/pilot/list/prices?businessId=${business.toUpperCase()}&venueId=${venueId.toUpperCase()}&packageIds=${packageId.toUpperCase()}`));
    expect(response.status).toBe(200);
    expect(call.mock.calls[0][1]).toEqual({ p_business_id: business, p_venue_id: venueId, p_package_ids: [packageId], p_off_list: false });
  });
});

describe("margins", () => {
  const ask = () => marginsGet(get("/margins", `&packageIds=${PACKAGE}`));

  it("gives exact margins with both dates to a caller who may see cost", async () => {
    session();
    const response = await ask();
    expect(response.status).toBe(200);
    expect((await response.json()).rows).toEqual([
      expect.objectContaining({ serving: "bottle", priceId: id(50), priceFrom: daysAgo(3), cost: { amountMinor: "1500", currency: "USD", receivedAt: daysAgo(60) }, margin: { state: "known", profitMinor: "3500", marginPercent: "70.0%", costPercent: "30.0%" } }),
      expect.objectContaining({ serving: "glass", priceId: id(200), pourMl: 150, margin: { state: "known", profitMinor: "900", marginPercent: "75.0%", costPercent: "25.0%" } }),
    ]);
  });

  it("ignores freight, case and unsettled costs, and dates a corrected delivery by its original", async () => {
    session({}, { tables: { stock_lots: [lotRow(0, daysAgo(60)), lotRow(1, daysAgo(30)), lotRow(2, daysAgo(1), id(300))],
      stock_movements: [reversalRow(0)],
      stock_receipt_costs: [costRow(0, "100"), costRow(1, "2000"), costRow(2, "200"), { ...costRow(1, "9000"), id: id(790), component_kind: "freight" },
        { ...costRow(1, "9100"), id: id(791), basis: "per_case" }, { ...costRow(1, "9200"), id: id(792), normalization_status: "unresolved" }] } });
    expect((await (await ask()).json()).rows[0].cost).toEqual({ amountMinor: "2000", currency: "USD", receivedAt: daysAgo(30) });
  });

  it("puts the lowest margin first and prices without one last", async () => {
    const taxed = { ...price("glass", 60, "100"), current: { ...price("glass", 60, "100").current, taxBasis: "includes_tax" } };
    session({ pilot_read_wine_prices: { data: { ...prices, prices: [price("bottle", null, "5000"), price("glass", 150, "1200"), price("glass", 90, "200"), taxed] }, error: null } });
    const rows = (await (await ask()).json()).rows as { pourMl: number | null; margin: object }[];
    expect(rows.map((row) => row.pourMl)).toEqual([90, null, 150, 60]);
    expect(rows[3].margin).toEqual({ state: "unavailable", reason: "tax_included" });
  });

  it("reads once more when a delivery is taken back or added during the read, and then answers from one moment", async () => {
    let reads = 0;
    session({}, { tables: { stock_lots: [lotRow(0, daysAgo(60)), lotRow(1, daysAgo(30))], stock_receipt_costs: [costRow(0, "1000"), costRow(1, "2000")] },
      onRead: (table, tables) => { if (table === "stock_receipt_costs" && (reads += 1) === 1) tables.stock_movements = [reversalRow(1)]; } });
    expect((await (await ask()).json()).rows[0].cost).toEqual({ amountMinor: "1000", currency: "USD", receivedAt: daysAgo(60) });
    let added = 0;
    session({}, { onRead: (table, tables) => { if (table === "stock_receipt_costs" && (added += 1) === 1) { tables.stock_lots.push(lotRow(1, daysAgo(1))); tables.stock_receipt_costs.push(costRow(1, "2500")); } } });
    expect((await (await ask()).json()).rows[0].cost).toEqual({ amountMinor: "2500", currency: "USD", receivedAt: daysAgo(1) });
  });

  it("says so when records keep changing, and when there are too many", async () => {
    let next = 1;
    session({}, { onRead: (table, tables) => { if (table === "stock_receipt_costs") tables.stock_lots.push(lotRow(next += 1, daysAgo(1))); } });
    const moving = await ask();
    expect([moving.status, (await moving.json()).code]).toEqual([409, "LIST_MARGIN_MOVING"]);
    session({}, { tables: { stock_movements: Array.from({ length: MAX_RECEIPT_ROWS + 1 }, (_, n) => ({ ...reversalRow(0), id: id(100_000 + n) })) } });
    const large = await ask();
    expect([large.status, (await large.json()).code]).toEqual([409, "LIST_MARGIN_LIMIT"]);
  });

  it("works margins out on the price in effect after the costs were read, or not at all", async () => {
    const changed = { ...prices, prices: [{ ...price("bottle", null, "6000"), current: { ...price("bottle", null, "6000").current, priceId: id(60) } }] };
    session({ pilot_read_wine_prices: (_, calls) => calls === 1 ? prices : changed });
    expect((await (await ask()).json()).rows).toEqual([expect.objectContaining({ priceId: id(60), priceMinor: "6000", margin: expect.objectContaining({ profitMinor: "4500" }) })]);
    session({ pilot_read_wine_prices: (_, calls) => calls % 2 ? prices : changed });
    expect((await (await ask()).json()).code).toBe("LIST_MARGIN_MOVING");
  });

  it("sees that only the bottle price changed, with the same wines and pours", async () => {
    const changed = { ...prices, prices: [{ ...price("bottle", null, "6000"), current: { ...price("bottle", null, "6000").current, priceId: id(60) } }, price("glass", 150, "1200")] };
    const { call } = session({ pilot_read_wine_prices: (_, calls) => calls === 1 ? prices : changed });
    expect((await (await ask()).json()).rows[0]).toMatchObject({ serving: "bottle", priceMinor: "6000" });
    expect(call).toHaveBeenCalledTimes(4);
  });

  it("does not use a cost that was taken back while the prices were read the second time", async () => {
    const tables = { stock_lots: [lotRow(0, daysAgo(60)), lotRow(1, daysAgo(30))], stock_receipt_costs: [costRow(0, "1000"), costRow(1, "2000")] };
    const { venue } = session({ pilot_read_wine_prices: (_, calls) => { if (calls === 2) venue.tables.stock_movements = [reversalRow(1)]; return prices; } }, { tables });
    expect((await (await ask()).json()).rows[0].cost).toEqual({ amountMinor: "1000", currency: "USD", receivedAt: daysAgo(60) });
    const added = session({ pilot_read_wine_prices: (_, calls) => { if (calls % 2 === 0) added.venue.tables.stock_receipt_costs.push(costRow(calls, "9000")); return prices; } }, { tables: { stock_lots: [0, 2, 4].map((n) => lotRow(n, daysAgo(60))) } });
    expect((await (await ask()).json()).code).toBe("LIST_MARGIN_MOVING");
  });

  it("asks for cost access again before a second read", async () => {
    let reads = 0;
    const { venue } = session({}, { onRead: (table, tables) => { if (table === "stock_receipt_costs" && (reads += 1) === 1) { tables.stock_movements = [reversalRow(5)]; tables.scope_grants = [grant({ view_cost: false })]; } } });
    const response = await ask();
    expect([response.status, (await response.json()).code]).toEqual([403, "LIST_COST_DENIED"]);
    expect(venue.reads.filter((read) => read.table === "stock_receipt_costs" && !read.countOnly && !read.filters.some(([name]) => name === "gt"))).toHaveLength(1);
  });

  it("gives no margin when one moment has costs in two currencies", async () => {
    session({}, { tables: { stock_lots: [lotRow(0, daysAgo(30)), lotRow(1, daysAgo(30))], stock_receipt_costs: [costRow(0, "1500"), costRow(1, "90000", "JPY")] } });
    expect((await (await ask()).json()).rows[0]).toMatchObject({ cost: null, margin: { state: "unavailable", reason: "costs_differ" } });
  });

  it("says no cost when the only delivery has none", async () => {
    session({}, { tables: { stock_lots: [lotRow()], stock_receipt_costs: [] } });
    expect((await (await ask()).json()).rows[0]).toMatchObject({ cost: null, margin: { state: "unavailable", reason: "no_cost" } });
  });

  it("refuses without the cost grant before any price or cost read", async () => {
    const { venue, call } = session({}, { tables: { scope_grants: [grant({ view_cost: false })] } });
    const response = await ask();
    expect([response.status, (await response.json()).code]).toEqual([403, "LIST_COST_DENIED"]);
    expect(call).not.toHaveBeenCalled();
    expect(venue.tablesRead()).not.toContain("stock_receipt_costs");
  });

  it("drops the figures when only cost access ended during the read", async () => {
    session({}, { onRead: (table, tables) => { if (table === "stock_receipt_costs") tables.scope_grants = [grant({ view_cost: false })]; } });
    const response = await ask();
    expect(response.status).toBe(403);
    expect(Object.keys(await response.json())).toEqual(["message"]);
  });
});

describe("changing the list and prices", () => {
  const remove = { action: "remove", requestKey: id(9), accountId: USER, businessId: BUSINESS, venueId: VENUE, approvalId: APPROVAL };
  const removed = { version: 1, kind: "remove", businessId: BUSINESS, venueId: VENUE, approvalId: APPROVAL, wine, replayed: false };
  const save = { requestKey: id(9), accountId: USER, businessId: BUSINESS, venueId: VENUE, currency: "USD", timeZone: "Europe/Paris", lines: [{ approvalId: APPROVAL, serving: "bottle", pourMl: null, expectedPriceId: id(50), expectedCurrentPriceId: id(50), amountMinor: "5500", taxBasis: "before_tax", startsAt: null }] };

  it("sends exactly what was confirmed, with the wine the person saw", async () => {
    const { call } = session({ pilot_list_remove: { data: removed, error: null } });
    const response = await listPost(post("", remove));
    expect([response.status, await response.json()]).toEqual([200, { ...removed, accountId: USER }]);
    expect(call.mock.calls).toEqual([["pilot_list_remove", { p_request_key: id(9), p_business_id: BUSINESS, p_venue_id: VENUE, p_approval_id: APPROVAL }]]);
  });

  it.each([["55000", "LIST_TILL_ITEM", 409], ["55000", "LIST_DELIVERY_OPEN", 409], ["PT409", "LIST_CHANGED", 409], ["42501", "SETUP_NOT_OWNER", 403],
    ["PT409", "LIST_PAGE_OUTDATED", 409], ["PT409", "LIST_TARGET_CHANGED", 409], ["PT409", "LIST_TIME_ZONE_CHANGED", 409], ["55000", "LIST_BOTTLE_ONLY", 409], ["55000", "LIST_PRICE_LIMIT", 409], ["22023", "LIST_START_REPEATED", 400],
  ])("answers %s %s in plain words with status %i, once", async (code, message, status) => {
    const { call } = session({ pilot_list_remove: refused(code, message) });
    const response = await listPost(post("", remove));
    const body = await response.json();
    expect([response.status, body.code]).toEqual([status, message]);
    expect(body.message).not.toContain("LIST_");
    expect(call).toHaveBeenCalledTimes(1);
  });

  it("sends a price save as text amounts and answers a stale one with 409", async () => {
    const { call } = session({ pilot_set_wine_prices: refused("PT409", "LIST_PRICE_STALE") });
    const response = await pricesPost(post("/prices", save));
    expect([response.status, (await response.json()).code]).toEqual([409, "LIST_PRICE_STALE"]);
    expect(call.mock.calls.filter(([name]) => name === "pilot_set_wine_prices")).toEqual([["pilot_set_wine_prices", { p_request_key: id(9), p_business_id: BUSINESS, p_venue_id: VENUE, p_currency: "USD", p_time_zone: "Europe/Paris", p_lines: save.lines }]]);
  });

  it("asks the database for a save by someone who is not an owner, and passes on its refusal", async () => {
    const { call } = session({ pilot_read_wine_prices: { data: { ...prices, canEdit: false }, error: null }, pilot_set_wine_prices: refused("42501", "SETUP_NOT_OWNER") });
    const response = await pricesPost(post("/prices", { ...save, lines: [{ ...save.lines[0], expectedPriceId: null, expectedCurrentPriceId: null }] }));
    expect([response.status, (await response.json()).code]).toEqual([403, "SETUP_NOT_OWNER"]);
    expect(call.mock.calls.at(-1)?.[0]).toBe("pilot_set_wine_prices");
  });

  it("leaves a price or time zone that changes after the first look to the database, with what the person saw", async () => {
    for (const code of ["LIST_PRICE_STALE", "LIST_TIME_ZONE_CHANGED"]) {
      const { call } = session({ pilot_read_wine_prices: { data: { ...prices, prices: [{ ...price("bottle", null, "5000"), newestPriceId: id(50) }] }, error: null }, pilot_set_wine_prices: refused("PT409", code) });
      const lines = [{ ...save.lines[0], startsAt: "2027-01-05T08:00" }];
      expect((await (await pricesPost(post("/prices", { ...save, lines }))).json()).code).toBe(code);
      expect(call.mock.calls.at(-1)?.[1]).toMatchObject({ p_time_zone: "Europe/Paris", p_lines: lines });
    }
  });

  describe("checks before a price save", () => {
    const owned = (more: object, answer: object = {}) => ({ ...prices, ...answer, prices: [{ ...price("bottle", null, "5000"), newestPriceId: id(50), ...more }] });
    const next = { ...price("bottle", null, "6000").current, priceId: id(60), from: "2027-01-10T00:00:00.000Z" };
    const tried = async (answer: object, change: object, more: object = {}, options: VenueOptions = {}) => {
      const { call } = session({ pilot_read_wine_prices: { data: answer, error: null }, pilot_set_wine_prices: refused("55000", "LIST_TILL_ITEM") }, options);
      const body = await (await pricesPost(post("/prices", { ...save, ...more, lines: [{ ...save.lines[0], ...change }] }))).json();
      return [body.code, call.mock.calls.some(([name]) => name === "pilot_set_wine_prices")];
    };
    const LEFT_TO_DATABASE = ["LIST_TILL_ITEM", true];

    it("refuse when a planned price started after the person looked", async () => {
      expect(await tried(owned({}), {})).toEqual(LEFT_TO_DATABASE);
      expect(await tried(owned({ newestPriceId: id(60), current: next }), { expectedPriceId: id(60) })).toEqual(["LIST_PRICE_STALE", false]);
    });

    it("leave a newer price to the database, because this request may be the one that saved it", async () => {
      expect(await tried(owned({ newestPriceId: id(61), current: { ...next, priceId: id(61) } }), {})).toEqual(LEFT_TO_DATABASE);
    });

    it("keep one planned change per price", async () => {
      const waiting = owned({ newestPriceId: id(60), next });
      expect(await tried(waiting, { expectedPriceId: id(60), startsAt: "2027-02-01T08:00" })).toEqual(["LIST_PLAN_WAITING", false]);
      expect(await tried(waiting, { expectedPriceId: id(60), startsAt: "2027-01-05T08:00" })).toEqual(LEFT_TO_DATABASE);
      expect(await tried(waiting, { expectedPriceId: id(60) })).toEqual(LEFT_TO_DATABASE);
    });

    it("refuse the change that is already planned, and leave the save that planned it to the database", async () => {
      const waiting = owned({ newestPriceId: id(60), next }), same = { expectedPriceId: id(60), startsAt: "2027-01-10T01:00", amountMinor: "6000" };
      expect(await tried(waiting, same)).toEqual(["LIST_PLAN_SAME", false]);
      expect(await tried(waiting, { ...same, amountMinor: "6001" })).toEqual(LEFT_TO_DATABASE);
      expect(await tried(waiting, { ...same, taxBasis: "includes_tax" })).toEqual(LEFT_TO_DATABASE);
      expect(await tried(waiting, { ...same, expectedPriceId: id(50) })).toEqual(LEFT_TO_DATABASE);
    });

    it("refuse the end of a price that is already planned the same way: it has no amount, tax or currency", async () => {
      const ending = owned({ newestPriceId: id(60), next: { ...next, amountMinor: null, currency: null, taxBasis: null } });
      const same = { expectedPriceId: id(60), startsAt: "2027-01-10T01:00", amountMinor: null, taxBasis: null };
      expect(await tried(ending, same)).toEqual(["LIST_PLAN_SAME", false]);
      expect(await tried(ending, { ...same, startsAt: "2027-01-09T01:00" })).toEqual(LEFT_TO_DATABASE);
      expect(await tried(ending, { ...same, amountMinor: "6000", taxBasis: "before_tax" })).toEqual(LEFT_TO_DATABASE);
    });

    it("refuse a start in another time zone than the person saw, or in an hour that happens twice", async () => {
      expect(await tried(owned({}, { timeZone: "America/New_York" }), { startsAt: "2027-01-05T08:00" })).toEqual(["LIST_TIME_ZONE_CHANGED", false]);
      expect(await tried(owned({}, { timeZone: "America/New_York" }), {})).toEqual(LEFT_TO_DATABASE);
      expect(await tried(owned({}), { startsAt: "2027-10-31T02:30" })).toEqual(["LIST_START_REPEATED", false]);
      expect(await tried(owned({}), { startsAt: "2027-03-28T02:30" })).toEqual(["LIST_START_INVALID", false]);
    });

    it("give a bottle price to a bottle only, but let one end", async () => {
      const keg = { tables: { pilot_v1_approved_catalog: [onList({ package_kind: "keg", volume_ml: 20000 })] } };
      expect(await tried(owned({}), {}, {}, keg)).toEqual(["LIST_BOTTLE_ONLY", false]);
      expect(await tried(owned({}), { amountMinor: null, taxBasis: null }, {}, keg)).toEqual(LEFT_TO_DATABASE);
    });
  });

  describe("replacing a wine", () => {
    const corrected = { producer: "Producer", wine: "Cuvée Neuve", vintageKind: "year", vintageYear: 2020, volumeMl: 750 };
    const other = { ...wine, packageId: id(201), wine: "Cuvée neuve", approvalId: id(42), removedAt: null, replacedBy: null, replaces: null };
    const replace = (target: object, more: object = {}) => ({ ...remove, action: "replace", wine: corrected, target, ...more });
    const tried = async (body: object, where: "listed" | "removed" | null, options: VenueOptions = {}) => {
      const { call } = session({ pilot_list_replace: refused("55000", "LIST_TILL_ITEM"),
        pilot_read_wine_list: (args) => ({ ...list, view: args.p_view, wines: args.p_view === where ? [other] : [], total: 0 }) }, options);
      const answer = await (await listPost(post("", body))).json();
      return [answer.code, call.mock.calls.filter(([name]) => name === "pilot_list_replace").map(([, args]) => args)];
    };
    const sent = [{ p_request_key: id(9), p_business_id: BUSINESS, p_venue_id: VENUE, p_approval_id: APPROVAL, p_wine: corrected, p_target: { state: "new" } }];

    it("goes on only when the corrected wine is what the person confirmed", async () => {
      expect(await tried(replace({ state: "new" }), null)).toEqual(["LIST_TILL_ITEM", sent]);
      for (const where of ["listed", "removed"] as const) expect(await tried(replace({ state: where, approvalId: id(42) }), where)).toEqual(["LIST_TARGET_EXISTS", []]);
      for (const [target, where] of [[{ state: "listed", approvalId: id(42) }, "removed"], [{ state: "listed", approvalId: id(42) }, null], [{ state: "new" }, "removed"],
        [{ state: "removed", approvalId: id(43) }, "removed"]] as const) expect(await tried(replace(target), where)).toEqual(["LIST_TARGET_CHANGED", []]);
    });

    it("refuses the same wine and another package, and leaves a wine off the list to the database", async () => {
      expect(await tried(replace({ state: "new" }, { wine: { ...corrected, wine: " CUVEE" } }), null)).toEqual(["LIST_SAME_WINE", []]);
      expect(await tried(replace({ state: "new" }), null, { tables: { pilot_v1_approved_catalog: [onList({ package_kind: "can" })] } })).toEqual(["LIST_BOTTLE_ONLY", []]);
      expect(await tried(replace({ state: "new" }), "listed", { tables: { pilot_v1_approved_catalog: [] } })).toEqual(["LIST_TILL_ITEM", sent]);
    });

    it("leaves a change that the same request saved during the check to the database", async () => {
      let looks = 0;
      expect(await tried(replace({ state: "new" }), "listed", { onRead: (table, tables) => { if (table === "pilot_v1_approved_catalog" && (looks += 1) === 2) tables[table] = []; } })).toEqual(["LIST_TILL_ITEM", sent]);
      expect(looks).toBe(2);
    });

    it("tells someone who is not an owner so, whatever the wine is", async () => {
      for (const package_kind of ["bottle", "can"]) {
        const { call } = session({ pilot_read_wine_list: { data: { ...list, canEdit: false }, error: null } }, { tables: { pilot_v1_approved_catalog: [onList({ package_kind })] } });
        const response = await listPost(post("", replace({ state: "new" })));
        expect([response.status, (await response.json()).code]).toEqual([403, "SETUP_NOT_OWNER"]);
        expect(call.mock.calls.map(([name]) => name)).not.toContain("pilot_list_replace");
      }
    });
  });

  it("refuses a change made on a page of another account before the database is asked", async () => {
    for (const [handler, body, path] of [[listPost, remove, ""], [pricesPost, save, "/prices"]] as const) {
      const { call, venue } = session();
      const response = await handler(post(path, { ...body, accountId: id(91) }));
      expect([response.status, (await response.json()).code]).toEqual([403, "LIST_OTHER_ACCOUNT"]);
      expect(call).not.toHaveBeenCalled();
      expect(venue.reads).toEqual([]);
    }
  });

  it("refuses a malformed body or a query string before the database", async () => {
    for (const [handler, body, path] of [[listPost, { ...remove, actorId: ACTOR }, ""], [listPost, { ...remove, action: "rename" }, ""], [pricesPost, { ...save, lines: [] }, "/prices"], [pricesPost, { ...save, timeZone: null, lines: [{ ...save.lines[0], startsAt: "2027-01-05T08:00" }] }, "/prices"], [pricesPost, save, "/prices?x=1"]] as const) {
      const { call } = session();
      expect((await handler(post(path, body))).status).toBe(400);
      expect(call).not.toHaveBeenCalled();
    }
  });

  it("tries a busy answer again, then says so without claiming a result", async () => {
    const { call } = session({ pilot_list_remove: refused("40001", "busy") });
    const response = await listPost(post("", remove));
    expect([response.status, response.headers.get("retry-after"), call.mock.calls.length]).toEqual([503, "1", 4]);
  });

  it("does not answer a session that changed during the work, not even with a refusal", async () => {
    for (const answer of [{ data: removed, error: null }, refused("55000", "LIST_TILL_ITEM")]) {
      const { venue } = session({ pilot_list_remove: answer });
      vi.mocked(venue.client.auth.getUser).mockResolvedValueOnce({ data: { user: { id: USER } }, error: null } as never).mockResolvedValueOnce({ data: { user: { id: id(91) } }, error: null } as never);
      const response = await listPost(post("", remove));
      expect(response.status).toBe(401);
      expect(JSON.stringify(await response.json())).not.toMatch(/Cuvee|LIST_/);
    }
  });
});
