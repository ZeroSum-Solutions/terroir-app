// @vitest-environment node
//
// The agent's stock and bottle reads, run against the real route handlers: the
// client's requests reach GET /api/pilot/stock and GET /api/pilot/physical/history,
// and only the database client behind them is synthetic. A cursor the client
// mangled, or a field a route renamed, therefore fails here.
import { beforeEach, describe, expect, it, vi } from "vitest";

import { packages, random, summaryEntries, summaryPage, viewRows, type Venue } from "@/adapters/pilot/stock-query/stock-venue.test-helper";
import { GET as historyRoute } from "@/app/api/pilot/physical/history/route";
import { GET as stockRoute } from "@/app/api/pilot/stock/route";
import { historyFixture } from "@/domains/custody/bottle-history.test-helper";
import { scope as historyScope } from "@/domains/custody/fixtures.test-helper";
import { encodeStockCursor, STOCK_PAGE_MAX_LIMIT } from "@/domains/custody/stock-page";
import { FAKE_ACTOR, FAKE_USER, fakeScopeClient, fakeVenueGrant } from "@/test/fixtures/pilot-scope-client";

import { createAgentAppClient, LOCAL_APP_ORIGIN } from "./app-client";
import { parseCliInput, runAgentCli } from "./cli";
import { findReadCommand, MAX_STOCK_ROWS, type AgentResult } from "./read-commands";
import { runReadCommand } from "./run-command";

const mock = vi.hoisted(() => ({ create: vi.fn(), history: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: mock.create }));
vi.mock("@/adapters/pilot/bottle-history", () => ({ readBottleHistory: mock.history }));

type Row = {
  kind: string; status: string; wine: string; place: string; bottleCount: number; addToTotal: boolean;
  remainingMl: number | null; packageId: string; lotId: string; placeId: string; bottleId: string | null;
};
type Bottle = { bottleId: string; status: string; placeId: string };

const LOTS = 100;

/** The first lots are tracked bottle by bottle; the rest have no bottle rows at all. */
const TRACKED = 75;

/**
 * 250 summary rows: 100 lot rows of 3 sealed, and for each tracked lot one open bottle
 * and one group of its 3 sealed bottles (0154 refuses a tracked count other than the balance).
 */
function venueOf250(): Venue {
  const r = random(7);
  const wines = packages();
  const places = [{ id: r.uuid(), label: "Cellar A", active: true }, { id: r.uuid(), label: "Bar B", active: true }];
  const venue: Venue = {
    businessId: "00000000-0000-4000-8000-000000000001", venueId: "00000000-0000-4000-8000-000000000002",
    places, lots: [], balances: [], bottles: [],
  };
  for (let n = 0; n < LOTS; n += 1) {
    const lot = { id: r.uuid(), identity: wines[n % wines.length] };
    const placeId = places[n % 3 === 0 ? 1 : 0].id;
    venue.lots.push(lot);
    venue.balances.push({ lotId: lot.id, accountId: r.uuid(), placeId, quantity: 3, postingVersion: 1, accountActive: true });
    const add = (status: "sealed" | "open", remainingMl: number) =>
      venue.bottles.push({ id: r.uuid(), lotId: lot.id, placeId, status, remainingMl, retired: false, stateVersion: 1 });
    if (n >= TRACKED) continue;
    add("open", 300);
    for (let sealed = 0; sealed < 3; sealed += 1) add("sealed", lot.identity.volume_ml);
  }
  return venue;
}

function serveVenue(venue: Venue) {
  const base = fakeScopeClient({
    grants: { data: [fakeVenueGrant({ tenant_id: venue.businessId, venue_id: venue.venueId })], error: null },
    businesses: { data: [{ id: venue.businessId, name: "Cellar Biz" }], error: null },
    venues: { data: [{ id: venue.venueId, business_id: venue.businessId, name: "Main Cellar" }], error: null },
  });
  mock.create.mockResolvedValue({
    ...base,
    from: (table: string) => {
      if (table !== "pilot_stock_bottles") return base.from(table);
      const filters: [string, string][] = [];
      let after = "";
      let end = 0;
      const query: Record<string, unknown> = {
        select: () => query, order: () => query,
        eq: (column: string, value: string) => { filters.push([column, value]); return query; },
        gt: (_column: string, value: string) => { after = value; return query; },
        range: (_from: number, to: number) => { end = to; return query; },
        then: (done: (value: unknown) => unknown) => Promise.resolve({
          data: viewRows(venue).filter((row) => row.bottle_id > after
            && filters.every(([column, value]) => (row as Record<string, unknown>)[column] === value)).slice(0, end + 1),
          error: null,
        }).then(done),
      };
      return query;
    },
    rpc: async (_name: string, args: { p_after: string | null; p_limit: number }) =>
      ({ data: summaryPage(venue, args.p_after, args.p_limit), error: null }),
  });
}

/** The agent client, with its app requests answered by the real routes. */
function agent(override?: (path: string) => Response | undefined) {
  const urls: URL[] = [];
  const fetchImpl = (async (input: URL | RequestInfo) => {
    const url = new URL(String(input));
    urls.push(url);
    const replaced = override?.(url.pathname);
    if (replaced) return replaced;
    if (url.pathname === "/api/pilot/session") {
      return new Response("{}", { headers: [["Set-Cookie", "sb-session=abc; Path=/; HttpOnly"]] });
    }
    if (url.pathname === "/api/pilot/workspaces") return Response.json({ contexts: [{ capabilities: { receive: false } }] });
    if (url.pathname === "/api/pilot/stock") return stockRoute(new Request(url));
    if (url.pathname === "/api/pilot/physical/history") return historyRoute(new Request(url));
    return Response.json({ message: "Not found." }, { status: 404 });
  }) as typeof fetch;
  const client = createAgentAppClient({
    kind: "terroir-agent-viewer", origin: LOCAL_APP_ORIGIN, email: "agent@example.test", password: "synthetic-password",
  }, fetchImpl);
  const run = (name: string, input: Record<string, unknown>) => {
    const command = findReadCommand(name);
    if (!command) throw new Error(name);
    return runReadCommand(command, input, client);
  };
  return { urls, client, run };
}

function dataOf(result: AgentResult): Record<string, unknown> {
  if (result.kind !== "ok") throw new Error(JSON.stringify(result));
  return result.data;
}

async function readAll(run: ReturnType<typeof agent>["run"], input: Record<string, unknown>) {
  const rows: Row[] = [];
  let cursor: string | undefined;
  let pages = 0;
  do {
    const data = dataOf(await run("stock_list", { ...input, ...(cursor ? { cursor } : {}) }));
    rows.push(...data.rows as Row[]);
    cursor = (data.nextCursor as string | null) ?? undefined;
    pages += 1;
    if (pages > 60) throw new Error("paging does not end");
  } while (cursor);
  return { rows, pages };
}

const keyOf = (row: Row) => row.kind === "open" ? `open:${row.bottleId}` : `${row.kind}:${row.lotId}:${row.placeId}:${row.status}`;

let venue: Venue;
let ids: { businessId: string; venueId: string };
beforeEach(() => {
  vi.resetAllMocks();
  venue = venueOf250();
  ids = { businessId: venue.businessId, venueId: venue.venueId };
  serveVenue(venue);
});

describe("stock_list over the paged stock route", () => {
  it("reads all 250 rows over several pages with no duplicate or omission", async () => {
    expect(summaryEntries(venue)).toHaveLength(250);
    const { run, urls } = agent();
    const { rows, pages } = await readAll(run, { ...ids, limit: 40 });
    expect(pages).toBe(7);
    expect(rows).toHaveLength(250);
    expect(new Set(rows.map(keyOf)).size).toBe(250);
    const expected = summaryEntries(venue).map(({ payload: p }) => p.kind === "open" ? `open:${p.bottle_id}`
      : `${p.kind}:${p.lot_id}:${p.custody_location_id}:${p.kind === "lot" ? "sealed" : p.status}`);
    expect(rows.map(keyOf)).toEqual(expected);
    const stockUrls = urls.filter((url) => url.pathname === "/api/pilot/stock");
    expect(stockUrls.every((url) => url.searchParams.get("mode") === "paged")).toBe(true);
  });

  it("does not count tracked sealed bottles twice", async () => {
    const { rows } = await readAll(agent().run, { ...ids, limit: MAX_STOCK_ROWS });
    const onHand = rows.filter((row) => row.addToTotal).reduce((sum, row) => sum + row.bottleCount, 0);
    expect(onHand).toBe(LOTS * 3 + TRACKED);
    const groups = rows.filter((row) => row.kind === "group");
    expect(groups).toHaveLength(TRACKED);
    expect(groups.every((row) => !row.addToTotal && row.bottleId === null && row.bottleCount === 3)).toBe(true);
    expect(rows.find((row) => row.kind === "lot")).toMatchObject({ bottleCount: 3, remainingMl: null, bottleId: null, addToTotal: true });
    expect(rows.find((row) => row.kind === "open")).toMatchObject({ bottleCount: 1, remainingMl: 300, addToTotal: true });
    const description = findReadCommand("stock_list")?.description ?? "";
    expect(description).toMatch(/part of its lot row's bottleCount, not extra stock/);
    expect(description).toMatch(/never add lot and group rows together/);
  });

  it("filters by text and by place across every page", async () => {
    const { run } = agent();
    const [cellar, bar] = venue.places;
    const all = (await readAll(run, { ...ids })).rows;
    const atBar = (await readAll(run, { ...ids, placeId: bar.id.toUpperCase(), limit: 7 })).rows;
    expect(atBar.map(keyOf)).toEqual(all.filter((row) => row.placeId === bar.id).map(keyOf));
    expect(atBar.length).toBeGreaterThan(7);
    const wine = (await readAll(run, { ...ids, query: "  Producer 2 2021 open ", placeId: cellar.id, limit: 5 })).rows;
    expect(wine.map(keyOf)).toEqual(all.filter((row) =>
      row.placeId === cellar.id && row.status === "open" && row.wine.startsWith("Producer 2 ")).map(keyOf));
    expect(wine.length).toBeGreaterThan(5);
    const none = dataOf(await run("stock_list", { ...ids, query: "no such wine" }));
    expect(none).toMatchObject({ rows: [], nextCursor: null, totalSummaryRows: 250 });
  });

  it("finds a vintage by the wine's year, never by digits inside an id", async () => {
    // A 2020 wine whose lot id holds "2019"; no wine in this venue is a 2019.
    const lot = venue.lots[0];
    const id = `20190000${lot.id.slice(8)}`;
    for (const row of [...venue.balances, ...venue.bottles]) if (row.lotId === lot.id) row.lotId = id;
    lot.id = id;
    const { run } = agent();
    expect((await readAll(run, { ...ids, query: "2019" })).rows).toEqual([]);
    const right = (await readAll(run, { ...ids, query: "2020" })).rows;
    expect(right.filter((row) => row.lotId === id).map((row) => row.kind).sort()).toEqual(["group", "lot", "open"]);
    for (const hidden of [id, lot.identity.package_id, lot.identity.wine_id]) {
      expect((await readAll(run, { ...ids, query: hidden })).rows, hidden).toEqual([]);
    }
  });

  it("takes open, sealed, closed and nv for what they say about a bottle, not for letters in a name", async () => {
    for (const [index, wine_name] of ["Open Road", "Copenhagen Canvas", "Closed Gate"].entries()) venue.lots[index].identity = { ...venue.lots[index].identity, wine_name };
    const { run } = agent();
    const all = (await readAll(run, { ...ids })).rows, find = async (query: string) => (await readAll(run, { ...ids, query })).rows.map(keyOf);
    for (const status of ["open", "sealed", "closed"]) expect(await find(status), status).toEqual(all.filter((row) => row.status === status).map(keyOf));
    expect(await find("nv")).toEqual([]);
    // A person who types the name still finds the wine, whatever its bottles are.
    const road = all.filter((row) => row.wine.includes("Open Road"));
    expect(new Set(road.map((row) => row.status)).size).toBeGreaterThan(1);
    expect(await find("open road")).toEqual(road.map(keyOf));
    expect(await find("open road sealed")).toEqual(road.filter((row) => row.status === "sealed").map(keyOf));
  });

  it("compares a status word and nv with the whole words beside them, across producer, wine and place", async () => {
    const named = [["Villa Openheimer", "Reopen Reserve"], ["Quinta", "Unsealed Reserve"], ["Sandbar", "Open-Road"], ["Open", "Road"], ["Estate", "Bin NV"], ["Quinta", "NV Reserve"]];
    for (const [index, [producer_name, wine_name]] of named.entries()) venue.lots[index].identity = { ...venue.lots[index].identity, producer_name, wine_name };
    venue.lots[6].identity = { ...venue.lots[6].identity, producer_name: "Maison", wine_name: "Brut", vintage_kind: "non_vintage", vintage_year: null };
    const closed = { ...venue.bottles[0], id: `c${venue.bottles[0].id.slice(1)}`, lotId: venue.lots[7].id, status: "closed" as const, remainingMl: 0 };
    venue.bottles.push(closed);
    const { run } = agent();
    const all = (await readAll(run, { ...ids })).rows, find = async (query: string) => (await readAll(run, { ...ids, query })).rows.map(keyOf);
    const lots = (...indexes: number[]) => all.filter((row) => indexes.some((index) => row.lotId === venue.lots[index].id));
    const keys = (rows: typeof all) => rows.map(keyOf);
    const only = (status: string, ...indexes: number[]) => keys(lots(...indexes).filter((row) => row.status === status));
    // The status alone: no name has these words side by side.
    expect(await find("villa open")).toEqual(only("open", 0));
    expect(await find("open reserve")).toEqual(only("open", 0, 1, 5));
    expect(await find("sealed reserve")).toEqual(only("sealed", 0, 1, 5));
    expect(await find("bar open")).toEqual(keys(all.filter((row) => row.status === "open" && (row.place === "Bar B" || row.wine.includes("Sandbar")))));
    // A name, whatever its bottles are.
    for (const typed of ["open road", "open-road", "Open-Road"]) expect(await find(typed), typed).toEqual(keys(lots(2, 3)));
    // "nv" alone is a wine without a vintage, and beside its own neighbour it is a name.
    expect(await find("nv")).toEqual(keys(lots(6)));
    expect(await find("brut nv")).toEqual(keys(lots(6)));
    expect(await find("bin nv")).toEqual(keys(lots(4)));
    expect(await find("nv reserve")).toEqual(keys(lots(5)));
    expect(await find("closed")).toEqual(only("closed", 7));
    expect(await find("closed")).toHaveLength(1);
    expect(await find("-")).toEqual([]);
  });

  it("looks for neighbours inside the wine's name or inside the place, never across the two", async () => {
    const named = [["Sample", "Wide Open"], ["Quinta", "Reserve"], ["Alpha", "Chablis"]];
    for (const [index, lot] of venue.lots.entries()) {
      const [producer_name, wine_name] = named[index] ?? ["Estate", "Cuvee"];
      lot.identity = { ...lot.identity, producer_name, wine_name, vintage_kind: "year", vintage_year: 2020 };
    }
    const { run } = agent(), find = async (query: string) => (await readAll(run, { ...ids, query })).rows;
    const label = (text: string) => { for (const place of venue.places) place.label = text; };
    label("Bar B");
    expect((await find("open bar")).length).toBeGreaterThan(0);
    expect((await find("open bar")).filter((row) => row.status !== "open")).toEqual([]);
    label("Open Bar");
    expect((await find("reserve open")).filter((row) => row.status !== "open")).toEqual([]);
    expect((await find("open bar")).some((row) => row.status === "sealed")).toBe(true);
    label("NV Rack");
    expect(await find("chablis nv")).toEqual([]);
    expect((await find("nv rack")).length).toBeGreaterThan(0);
  });

  it("finds a place called NV by its whole name", async () => {
    venue.places[0].label = "Rack NV";
    const { run } = agent();
    const all = (await readAll(run, { ...ids })).rows;
    expect((await readAll(run, { ...ids, query: "rack nv" })).rows.map(keyOf)).toEqual(all.filter((row) => row.placeId === venue.places[0].id).map(keyOf));
  });

  it("takes a number whole, so 1 isn't found in Bin 10", async () => {
    const [ten, one] = venue.places;
    [ten.label, one.label] = ["Bin 10", "Bin 1"];
    for (const lot of venue.lots) lot.identity = { ...lot.identity, producer_name: "Estate", wine_name: "Cuvee B12" };
    const { run } = agent();
    const all = (await readAll(run, { ...ids })).rows, find = async (query: string) => (await readAll(run, { ...ids, query })).rows.map(keyOf);
    const at = (place: { id: string }) => all.filter((row) => row.placeId === place.id).map(keyOf);
    expect(await find("bin 1")).toEqual(at(one));
    expect(await find("1")).toEqual(at(one));
    expect(await find("10")).toEqual(at(ten));
    expect(await find("b1")).toEqual([]);
    for (const whole of ["b12", "12", "est"]) expect(await find(whole), whole).toHaveLength(all.length);
  });

  it("says stock changed, never an empty list, when the fingerprint is stale", async () => {
    const { run } = agent();
    const first = dataOf(await run("stock_list", { ...ids, limit: 10 }));
    venue.balances[0].postingVersion += 1;
    const next = await run("stock_list", { ...ids, limit: 10, cursor: first.nextCursor });
    expect(next).toEqual({ kind: "error", status: 409, message: expect.stringMatching(/Stock changed.*start again without a cursor/) });
  });

  it("refuses a malformed cursor before any request, and a forged or other-venue cursor at the route", async () => {
    const { run, urls } = agent();
    for (const cursor of ["not a cursor", "abc", "a.b.c", "", `${"a".repeat(1024)}.b`]) {
      expect(await run("stock_list", { ...ids, cursor })).toMatchObject({ kind: "error", status: 400, message: expect.stringMatching(/Start again without a cursor/) });
    }
    expect(urls).toHaveLength(0);
    const elsewhere = encodeStockCursor({ businessId: venue.businessId, venueId: venue.places[0].id,
      lastKey: `2:${venue.bottles[0].id}`, fingerprint: "a".repeat(32) });
    for (const cursor of ["abc.def", elsewhere]) {
      expect(await run("stock_list", { ...ids, cursor })).toMatchObject({ kind: "error", status: 400, message: expect.stringMatching(/cursor/) });
    }
  });

  it("refuses half a venue, a venue the viewer cannot see, and an answer for another venue", async () => {
    const { run, urls } = agent();
    for (const half of [{ businessId: ids.businessId }, { venueId: ids.venueId }]) {
      expect(await run("stock_list", half)).toMatchObject({ kind: "error", status: 400, message: expect.stringMatching(/together/) });
    }
    expect(urls).toHaveLength(0);
    const swapped = await run("stock_list", { businessId: ids.venueId, venueId: ids.businessId });
    expect(swapped.kind).toBe("error");

    const real = await stockRoute(new Request(`http://localhost/api/pilot/stock?mode=paged&businessId=${ids.businessId}&venueId=${ids.venueId}`));
    const body = await real.json() as { scope: Record<string, string> };
    for (const key of ["tenantId", "venueId"]) {
      const other = { ...body, scope: { ...body.scope, [key]: venue.places[0].id } };
      const wrong = agent((path) => path === "/api/pilot/stock" ? Response.json(other) : undefined);
      expect(await wrong.run("stock_list", ids)).toMatchObject({ kind: "error", status: 502, message: expect.stringMatching(/different venue/) });
    }
  });

  it("keeps the route's page limit and refuses more", async () => {
    expect(MAX_STOCK_ROWS).toBe(STOCK_PAGE_MAX_LIMIT);
    expect(await agent().run("stock_list", { ...ids, limit: MAX_STOCK_ROWS + 1 })).toMatchObject({ kind: "error", status: 400 });
    expect(dataOf(await agent().run("stock_list", { ...ids, limit: MAX_STOCK_ROWS })).rows).toHaveLength(MAX_STOCK_ROWS);
  });
});

describe("bottles_list over the exact-bottle page", () => {
  it("reads every tracked bottle of one package once, and narrows to a place", async () => {
    const { run } = agent();
    const { package_id: packageId } = packages()[0];
    const expected = viewRows(venue).filter((row) => row.package_id === packageId);
    const readBottles = async (input: Record<string, unknown>) => {
      const bottles: Bottle[] = [];
      let after: unknown = null;
      do {
        const data = dataOf(await run("bottles_list", { ...ids, packageId, limit: 9, ...input, ...(after ? { afterBottleId: after } : {}) }));
        bottles.push(...data.bottles as Bottle[]);
        after = data.nextAfterBottleId;
      } while (after);
      return bottles;
    };
    const all = await readBottles({});
    expect(all.map((row) => row.bottleId)).toEqual(expected.map((row) => row.bottle_id));
    expect(all.length).toBeGreaterThan(18);
    const place = venue.places[1].id;
    expect((await readBottles({ placeId: place })).map((row) => row.bottleId))
      .toEqual(expected.filter((row) => row.custody_location_id === place).map((row) => row.bottle_id));
  });

  it("can miss a bottle added between pages, so the description says to start again", async () => {
    const { run } = agent();
    const lot = venue.lots[0];
    const input = { ...ids, packageId: lot.identity.package_id };
    const first = dataOf(await run("bottles_list", { ...input, limit: 5 }));
    // Its id sorts before the page already read.
    const added = "00000000-0000-4000-8000-00000000abcd";
    venue.bottles.push({ id: added, lotId: lot.id, placeId: venue.places[1].id, status: "open", remainingMl: 100, retired: false, stateVersion: 1 });
    const rest = dataOf(await run("bottles_list", { ...input, limit: 100, afterBottleId: first.nextAfterBottleId }));
    expect(rest.nextAfterBottleId).toBeNull();
    expect((rest.bottles as Bottle[]).map((row) => row.bottleId)).not.toContain(added);
    const again = dataOf(await run("bottles_list", { ...input, limit: 5 }));
    expect((again.bottles as Bottle[])[0].bottleId).toBe(added);
    const description = findReadCommand("bottles_list")?.description ?? "";
    expect(description).toMatch(/Each page is a separate read/);
    expect(description).toMatch(/start again without afterBottleId, and use stock_list to count/);
  });

  it("asks for packageId in plain words, and refuses an answer for another package", async () => {
    const { run } = agent();
    expect(await run("bottles_list", ids)).toMatchObject({ kind: "error", status: 400, message: expect.stringMatching(/packageId is required/) });
    const other = { detail: "exact-bottles", scope: { tenantId: ids.businessId, venueId: ids.venueId }, packageId: packages()[1].package_id,
      hasMore: false, nextAfterBottleId: null, asOf: "2026-01-01T00:00:00.000Z", bottles: [] };
    const wrong = agent((path) => path === "/api/pilot/stock" ? Response.json(other) : undefined);
    expect(await wrong.run("bottles_list", { ...ids, packageId: packages()[0].package_id })).toMatchObject({ kind: "error", status: 502 });
  });
});

describe("bottle_history over the history route", () => {
  const history = historyFixture();
  const input = { businessId: historyScope.tenantId, venueId: historyScope.venueId, bottleId: history.bottle.bottleId };
  beforeEach(() => {
    serveVenue({ businessId: historyScope.tenantId, venueId: historyScope.venueId, places: [], lots: [], balances: [], bottles: [] });
    mock.history.mockResolvedValue(history);
  });

  it("returns what happened to the bottle, without who did it", async () => {
    const { run, urls } = agent();
    const result = await run("bottle_history", input);
    expect(dataOf(result)).toMatchObject({
      bottle: { bottleId: input.bottleId, status: "open", remainingMl: 400, capacityMl: 750, retired: false },
      events: [
        { kind: "pour", before: { status: "open", remainingMl: 750 }, after: { status: "open", remainingMl: 625 } },
        { kind: "waste", before: { remainingMl: 625 }, after: { remainingMl: 400 } },
      ],
    });
    const text = JSON.stringify(result);
    for (const hidden of [historyScope.actorId, history.actorUserId, history.events[0].operationKey]) expect(text).not.toContain(hidden);
    expect(text).not.toMatch(/actor|operationKey|canService/i);
    expect(urls.at(-1)?.searchParams.get("bottleId")).toBe(input.bottleId);
  });

  it("reads a bottle that was written off, and one whose write-off was undone", async () => {
    const [first] = history.events, start = { ...history.bottle, remainingMl: 750, stateVersion: 1 };
    const ended = { ...start, status: "closed" as const, remainingMl: 0, stateVersion: 2 }, back = { ...start, stateVersion: 3 };
    const off = { ...first, kind: "write_off" as const, before: start, after: ended };
    const undo = { ...history.events[1], kind: "undo" as const, before: ended, after: back, reversesEventId: off.eventId };
    mock.history.mockResolvedValueOnce(historyFixture({ bottle: ended, events: [off] }));
    expect(dataOf(await agent().run("bottle_history", input))).toMatchObject({ bottle: { status: "closed" }, events: [{ kind: "write_off", after: { status: "closed", remainingMl: 0 } }] });
    mock.history.mockResolvedValueOnce(historyFixture({ bottle: back, events: [off, undo] }));
    expect(dataOf(await agent().run("bottle_history", input))).toMatchObject({ events: [{ kind: "write_off" }, { kind: "undo", reversesEventId: off.eventId }] });
  });

  it("names the likely cause when the bottle cannot be read, and refuses an answer for another bottle", async () => {
    mock.history.mockRejectedValueOnce(new Error("private detail"));
    expect(await agent().run("bottle_history", input)).toEqual({ kind: "error", status: 503,
      message: expect.stringMatching(/Check that bottleId belongs to this venue/) });
    expect(await agent().run("bottle_history", { ...input, bottleId: historyScope.actorId })).toMatchObject({ kind: "error", status: 502 });
    expect(await agent().run("bottle_history", {})).toMatchObject({ kind: "error", status: 400, message: expect.stringMatching(/bottleId is required/) });
  });
});

describe("what the stock reads give away", () => {
  it("drops costs, actor ids and emails even when a route starts to send them", async () => {
    const leak = { costMinor: 4200, unitCost: 42, actorUserId: FAKE_USER, email: "person@example.test" };
    const packageId = packages()[0].package_id;
    const read = async (params: string) => (await stockRoute(new Request(
      `http://localhost/api/pilot/stock?mode=paged&businessId=${ids.businessId}&venueId=${ids.venueId}${params}`))).json() as Promise<Record<string, unknown>>;
    const page = await read("&limit=100");
    const bottles = await read(`&packageId=${packageId}`);
    const spread = (rows: unknown) => (rows as Record<string, object>[]).map((row) => ({ ...row, ...leak, identity: { ...row.identity, ...leak } }));
    const bodies = [
      ["stock_list", {}, { ...page, ...leak, items: spread(page.items) }],
      ["bottles_list", { packageId }, { ...bottles, ...leak, bottles: spread(bottles.bottles) }],
    ] as const;
    for (const [name, extra, body] of bodies) {
      const result = await agent((path) => path === "/api/pilot/stock" ? Response.json(body) : undefined).run(name, { ...ids, ...extra });
      expect(result.kind).toBe("ok");
      const text = JSON.stringify(result);
      expect(text).not.toMatch(/cost|actor|email|@/i);
      for (const actor of [FAKE_USER, FAKE_ACTOR]) expect(text).not.toContain(actor);
    }
  });

  it("drops the same fields from a bottle's history", async () => {
    const history = historyFixture();
    const leak = { costMinor: 4200, email: "person@example.test" };
    const body = { ...history, ...leak, bottle: { ...history.bottle, ...leak },
      events: history.events.map((event) => ({ ...event, ...leak, before: { ...event.before, ...leak }, after: { ...event.after, ...leak } })) };
    const result = await agent((path) => path === "/api/pilot/physical/history" ? Response.json(body) : undefined)
      .run("bottle_history", { bottleId: history.bottle.bottleId });
    expect(dataOf(result).events).toHaveLength(2);
    expect(JSON.stringify(result)).not.toMatch(/cost|actor|email|@/i);
  });

  it("refuses a path that is not on the list, the neighbouring history lookup included", async () => {
    const { client, urls } = agent();
    for (const path of ["/api/pilot/physical/history/bottles", "/api/pilot/stock/export", "/api/pilot/physical/history/"]) {
      await expect(client.get({ path: path as never, params: [] })).rejects.toThrow(/not on the agent read list/);
    }
    expect(urls).toHaveLength(0);
  });
});

describe("CLI flags for the stock reads", () => {
  it("takes the new flags as given and refuses ones a command does not use", async () => {
    expect(parseCliInput(["--query", "clos 2019", "--placeId", "p", "--packageId", "k", "--afterBottleId", "a", "--bottleId", "b", "--limit", "7"]))
      .toEqual({ query: "clos 2019", placeId: "p", packageId: "k", afterBottleId: "a", bottleId: "b", limit: 7 });
    expect(() => parseCliInput(["--place", "p"])).toThrow();

    const { client } = agent();
    const cli = async (...args: string[]) => {
      let out = "";
      const code = await runAgentCli(args, { clientFactory: () => client, io: { stdout: (text) => { out += text; }, stderr: () => undefined } });
      return { code, out };
    };
    const scoped = ["--businessId", ids.businessId, "--venueId", ids.venueId];
    const found = await cli("stock_list", ...scoped, "--query", "Producer 1", "--limit", "3");
    expect(found.code).toBe(0);
    expect((JSON.parse(found.out) as { data: { rows: Row[] } }).data.rows).toHaveLength(3);
    for (const args of [["--packageId", ids.venueId], ["--query="], ["--placeId", "cellar"], ["--cursor="]]) {
      const refused = await cli("stock_list", ...scoped, ...args);
      expect(refused.code, args.join(" ")).toBe(1);
      expect(JSON.parse(refused.out)).toMatchObject({ kind: "error", status: 400 });
    }
  });
});
