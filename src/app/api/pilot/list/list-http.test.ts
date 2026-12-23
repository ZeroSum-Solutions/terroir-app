// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ACTOR, BUSINESS, costRow, daysAgo, grant, id, lotRow, NOW, OTHER_VENUE, PACKAGE, reversalRow, USER, VENUE, venueClient, type VenueOptions } from "@/adapters/pilot/purchasing/venue.fixtures.test-helper";
import { MAX_RECEIPT_ROWS } from "@/adapters/pilot/purchasing/ledger-rows";
import { LIST_REFUSALS } from "@/domains/pilot/list/contract";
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

  // Which wines are on the list is decided in the database (0185, wine_list_guards.test.sql): here only what is asked.
  it("asks for wines off the list only when an owner's page names them, never for the list or margins", async () => {
    for (const [handler, path, more, offList] of [[pricesGet, "/prices", LISTED, false], [pricesGet, "/prices", `${LISTED}&offList=yes`, true], [marginsGet, "/margins", LISTED, false], [listGet, "", "", false]] as const) {
      const { call } = session();
      expect((await handler(get(path, more))).status).toBe(200);
      const [first] = call.mock.calls.filter(([name]) => name === "pilot_read_wine_prices");
      expect(first[1]).toEqual({ p_business_id: BUSINESS, p_venue_id: VENUE, p_package_ids: [PACKAGE], p_off_list: offList });
    }
    for (const [handler, path, more] of [[pricesGet, "/prices", "&offList=1"], [marginsGet, "/margins", "&offList=yes"]] as const) {
      session();
      expect((await handler(get(path, `${LISTED}${more}`))).status).toBe(400);
    }
  });

  // Put back by someone else between the two reads, a wine would stand among the removed ones with a price that is in effect.
  it("gives no prices with a page of removed wines", async () => {
    const { call } = session({ pilot_read_wine_list: (args) => ({ ...list, view: args.p_view }), pilot_read_wine_prices: (args) => (args.p_package_ids as string[]).length === 0 ? { ...prices, prices: [] } : prices });
    const response = await listGet(get("", "&view=removed"));
    expect([response.status, await response.json()]).toMatchObject([200, { list: { view: "removed", wines: [{ approvalId: APPROVAL }] }, prices: { currency: "USD", canEdit: true, prices: [] } }]);
    for (const [name, args] of call.mock.calls) if (name === "pilot_read_wine_prices") expect(args.p_package_ids).toEqual([]);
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
    expect(call.mock.calls.slice(0, -1)).toEqual([["pilot_list_remove", { p_request_key: id(9), p_business_id: BUSINESS, p_venue_id: VENUE, p_approval_id: APPROVAL }]]);
  });

  it.each([["55000", "LIST_TILL_ITEM", 409], ["55000", "LIST_DELIVERY_OPEN", 409], ["PT409", "LIST_CHANGED", 409], ["42501", "SETUP_NOT_OWNER", 403],
    ["PT409", "LIST_PAGE_OUTDATED", 409], ["PT409", "LIST_TARGET_CHANGED", 409], ["PT409", "LIST_TIME_ZONE_CHANGED", 409], ["55000", "LIST_BOTTLE_ONLY", 409], ["55000", "LIST_PRICE_LIMIT", 409], ["22023", "LIST_START_REPEATED", 400],
  ])("answers %s %s in plain words with status %i, once", async (code, message, status) => {
    const { call } = session({ pilot_list_remove: refused(code, message) });
    const response = await listPost(post("", remove));
    const body = await response.json();
    expect([response.status, body.code]).toEqual([status, message]);
    expect(body.message).not.toContain("LIST_");
    expect(call.mock.calls.filter(([name]) => name === "pilot_list_remove")).toHaveLength(1);
  });

  it("sends a price save as text amounts and answers a stale one with 409", async () => {
    const { call } = session({ pilot_set_wine_prices: refused("PT409", "LIST_PRICE_STALE") });
    const response = await pricesPost(post("/prices", save));
    expect([response.status, (await response.json()).code]).toEqual([409, "LIST_PRICE_STALE"]);
    expect(call.mock.calls.filter(([name]) => name === "pilot_set_wine_prices")).toEqual([["pilot_set_wine_prices", { p_request_key: id(9), p_business_id: BUSINESS, p_venue_id: VENUE, p_currency: "USD", p_time_zone: "Europe/Paris", p_lines: save.lines }]]);
  });

  it("passes on the newest price and the one in effect, each as itself", async () => {
    const plan = { ...save.lines[0], expectedPriceId: id(60), expectedCurrentPriceId: id(50), startsAt: "2027-01-05T08:00" }, onlyPlanned = { ...plan, serving: "glass", pourMl: 150, expectedCurrentPriceId: null };
    const { call } = session({ pilot_set_wine_prices: refused("PT409", "LIST_PRICE_STALE") });
    await pricesPost(post("/prices", { ...save, lines: [plan, onlyPlanned] }));
    expect(call.mock.calls[0]).toEqual(["pilot_set_wine_prices", { p_request_key: id(9), p_business_id: BUSINESS, p_venue_id: VENUE, p_currency: "USD", p_time_zone: "Europe/Paris", p_lines: [
      { approvalId: APPROVAL, serving: "bottle", pourMl: null, expectedPriceId: id(60), expectedCurrentPriceId: id(50), amountMinor: "5500", taxBasis: "before_tax", startsAt: "2027-01-05T08:00" },
      { approvalId: APPROVAL, serving: "glass", pourMl: 150, expectedPriceId: id(60), expectedCurrentPriceId: null, amountMinor: "5500", taxBasis: "before_tax", startsAt: "2027-01-05T08:00" },
    ] }]);
  });

  const corrected = { producer: "Producer", wine: "Cuvée Neuve", vintageKind: "year", vintageYear: 2020, volumeMl: 750 };
  const replace = { ...remove, action: "replace", wine: corrected, target: { state: "new" } };

  // The database decides (0185, wine_list_guards.test.sql). A look before it answered some of these with another refusal.
  describe("nothing is looked at before the database is asked", () => {
    const line = save.lines[0], later = { ...line, startsAt: "2027-01-05T08:00" };
    const planned = { ...prices, prices: [{ ...price("bottle", null, "5000"), newestPriceId: id(60), next: { ...price("bottle", null, "6000").current, priceId: id(60), from: "2027-01-01T00:00:00.000Z" } }] };
    const keg = { tables: { pilot_v1_approved_catalog: [onList({ package_kind: "keg", volume_ml: 20000 })] } };
    const other = { ...list, wines: [{ ...list.wines[0], wine: "Cuvée Neuve", approvalId: id(42) }] };
    it.each<[string, object, string, string, Answers, VenueOptions]>([
      ["a turned-off owner", save, "42501", "SETUP_ACTOR_DISABLED", { pilot_read_wine_prices: refused("42501", "LIST_DENIED") }, { tables: { pilot_v1_approved_catalog: [] } }],
      ["someone else with an hour that happens twice", { ...save, lines: [{ ...line, startsAt: "2027-10-31T02:30" }] }, "42501", "SETUP_NOT_OWNER", { pilot_read_wine_prices: { data: { ...prices, canEdit: false }, error: null } }, {}],
      ["someone else with an hour that is skipped", { ...save, lines: [{ ...line, startsAt: "2027-03-28T02:30" }] }, "42501", "SETUP_NOT_OWNER", { pilot_read_wine_prices: { data: { ...prices, canEdit: false }, error: null } }, {}],
      ["a time zone that was cleared", { ...save, lines: [later] }, "55000", "LIST_TIME_ZONE_NOT_SET", { pilot_read_wine_prices: { data: { ...prices, timeZone: null, prices: [{ ...price("bottle", null, "5000"), newestPriceId: id(50) }] }, error: null } }, {}],
      ["a start over a year away behind a plan", { ...save, lines: [{ ...later, expectedPriceId: id(60), startsAt: "2029-01-05T08:00" }] }, "22023", "LIST_START_INVALID", { pilot_read_wine_prices: { data: planned, error: null } }, {}],
      ["a used key with a bottle price for a keg", save, "23505", "SETUP_KEY_CONFLICT", {}, keg],
      ["a used key with a corrected wine that is here", replace, "23505", "SETUP_KEY_CONFLICT", { pilot_read_wine_list: { data: other, error: null } }, {}],
      ["a corrected wine that is here", replace, "PT409", "LIST_TARGET_EXISTS", { pilot_read_wine_list: { data: other, error: null } }, {}],
      ["someone else correcting a wine", replace, "42501", "SETUP_NOT_OWNER", { pilot_read_wine_list: { data: { ...list, canEdit: false }, error: null } }, {}],
    ])("%s", async (_, body, code, message, answers, options) => {
      const [handler, path, name] = "action" in body ? [listPost, "", "pilot_list_replace"] as const : [pricesPost, "/prices", "pilot_set_wine_prices"] as const;
      const { call, venue } = session({ ...answers, [name]: refused(code, message) }, options);
      const response = await handler(post(path, body));
      expect((await response.json()).code).toBe(message);
      expect(call.mock.calls[0]?.[0]).toBe(name);
      expect(call.mock.calls.filter(([other]) => other === name)).toHaveLength(1);
      expect(venue.reads).toEqual([]);
    });

    it("sends the corrected wine and what the person saw of it", async () => {
      const { call } = session({ pilot_list_replace: refused("55000", "LIST_TILL_ITEM") });
      expect((await (await listPost(post("", replace))).json()).code).toBe("LIST_TILL_ITEM");
      expect(call.mock.calls[0]).toEqual(["pilot_list_replace", { p_request_key: id(9), p_business_id: BUSINESS, p_venue_id: VENUE, p_approval_id: APPROVAL, p_wine: corrected, p_target: { state: "new" } }]);
    });
  });

  describe("an owner who is no longer one when the answer comes", () => {
    const replaced = { ...removed, kind: "replace", approvalId: id(42), wine: { ...wine, packageId: id(201), wine: "Cuvée Neuve" }, replaced: wine, outcome: "added" };
    const saved = { version: 1, kind: "set_prices", businessId: BUSINESS, venueId: VENUE, currency: "USD", lines: [{ packageId: PACKAGE, serving: "bottle", pourMl: null, priceId: id(61), outcome: "saved" }], replayed: false };
    const writes = [[listPost, "", remove, "pilot_list_remove", removed], [listPost, "", replace, "pilot_list_replace", replaced], [pricesPost, "/prices", save, "pilot_set_wine_prices", saved]] as const;
    const ended: Answers[string][] = [{ data: { ...prices, canEdit: false, prices: [] }, error: null }, refused("42501", "LIST_DENIED")];

    it("is told that it was saved, and nothing about it", async () => {
      for (const [handler, path, body, name, answer] of writes) for (const now of ended) {
        const { call } = session({ [name]: { data: answer, error: null }, pilot_read_wine_prices: now });
        const response = await handler(post(path, body)), text = await response.text();
        expect([response.status, JSON.parse(text)]).toEqual([403, { code: "LIST_SAVED_ACCESS_ENDED", message: expect.stringMatching(/^Your change was saved\./) }]);
        expect(text).not.toMatch(/Cuv|0000-4000/);
        expect(call.mock.calls.at(-1)).toEqual(["pilot_read_wine_prices", { p_business_id: BUSINESS, p_venue_id: VENUE, p_package_ids: [], p_off_list: false }]);
      }
    });

    it("is told that it was not saved, and not why", async () => {
      for (const [handler, path, body, name] of writes) for (const now of ended) for (const [code, message] of [["55000", "LIST_DELIVERY_WAITING"], ["PT409", "LIST_TARGET_EXISTS"], ["PT409", "LIST_PRICE_STALE"]]) {
        session({ [name]: refused(code, message), pilot_read_wine_prices: now });
        const response = await handler(post(path, body));
        expect([response.status, await response.json()]).toEqual([403, { code: "LIST_NOT_SAVED_ACCESS_ENDED", message: expect.stringMatching(/^Nothing was saved\./) }]);
      }
    });

    it("is not told that something was saved when every price was already like that", async () => {
      const same = { ...saved.lines[0], priceId: null, outcome: "unchanged" }, end = { ...save, lines: [{ ...save.lines[0], expectedPriceId: null, expectedCurrentPriceId: null, amountMinor: null, taxBasis: null }] };
      for (const now of ended) for (const [lines, replayed, code] of [[[same], false, "LIST_NOT_SAVED_ACCESS_ENDED"], [[same], true, "LIST_NOT_SAVED_ACCESS_ENDED"], [[same, saved.lines[0]], false, "LIST_SAVED_ACCESS_ENDED"]] as const) {
        session({ pilot_set_wine_prices: { data: { ...saved, lines, replayed }, error: null }, pilot_read_wine_prices: now });
        const response = await pricesPost(post("/prices", end));
        expect([response.status, (await response.json()).code]).toEqual([403, code]);
      }
    });

    it("gets no claim at all when that cannot be read, and a retry finds the stored answer", async () => {
      for (const [handler, path, body, name, answer] of writes) {
        let reads = 0, sent = 0;
        const { call } = session({ [name]: () => ({ ...answer, replayed: (sent += 1) > 1 }) });
        const through = call.getMockImplementation()!;
        call.mockImplementation(async (called, args) => called === "pilot_read_wine_prices" && (reads += 1) === 1 ? refused("XX000", "fault") : through(called, args));
        const first = await handler(post(path, body));
        expect([first.status, (await first.json()).code]).toEqual([503, "SETUP_UNAVAILABLE"]);
        const again = await handler(post(path, body));
        expect([again.status, await again.json()]).toEqual([200, { ...answer, replayed: true, accountId: USER }]);
        const [one, two] = call.mock.calls.filter(([called]) => called === name);
        expect(two).toEqual(one);
      }
    });

    it("gets no reason either when that cannot be read after a refusal", async () => {
      for (const [handler, path, body, name] of writes) {
        session({ [name]: refused("PT409", "LIST_CHANGED"), pilot_read_wine_prices: refused("XX000", "fault") });
        const response = await handler(post(path, body)), text = await response.text();
        expect([response.status, JSON.parse(text).code]).toEqual([503, "SETUP_UNAVAILABLE"]);
        expect(text).not.toMatch(/LIST_|changed on the list/);
      }
    });

    it("still gets the full answer while an owner", async () => {
      for (const [handler, path, body, name, answer] of writes) {
        session({ [name]: { data: answer, error: null } });
        const response = await handler(post(path, body));
        expect([response.status, await response.json()]).toEqual([200, { ...answer, accountId: USER }]);
      }
    });
  });

  it("says what fits in one request when a body is too large", async () => {
    for (const [handler, body, path] of [[listPost, remove, ""], [pricesPost, save, "/prices"]] as const) {
      const { call } = session();
      const response = await handler(post(path, { ...body, filler: "x".repeat(2_000_000) })), answer = await response.json();
      expect([response.status, answer.code]).toEqual([413, "SETUP_REQUEST_TOO_LARGE"]);
      expect(answer.message).toMatch(/one change to the list, or up to 100 prices/);
      expect(call).not.toHaveBeenCalled();
    }
  });

  it("says what each refusal is about in words that hold for every way to get it", () => {
    expect(LIST_REFUSALS.LIST_PRICE_STALE.message).toMatch(/a planned price started/);
    expect(LIST_REFUSALS.SETUP_NOT_OWNER.message).toMatch(/change.*see/);
    expect(LIST_REFUSALS.LIST_START_REPEATED.message).toMatch(/this time happens twice/);
    // Some clocks change by half an hour.
    expect(LIST_REFUSALS.LIST_START_INVALID.message).toMatch(/choose another time\.$/);
    expect(LIST_REFUSALS.LIST_SAME_WINE.message).toMatch(/accent/);
    expect(LIST_REFUSALS.LIST_TARGET_EXISTS.message).toMatch(/accents, spaces or punctuation/);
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
