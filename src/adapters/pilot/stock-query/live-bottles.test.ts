import { describe, expect, it } from "vitest";

import { readPhysicalStock } from "@/adapters/pilot/physical-stock";
import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { generateVenue, liveAnswer, LIVE_BOTTLES_MISSING, venueClient, viewRows, type Bottle, type ClientOptions, type Venue } from "./stock-venue.test-helper";

const NOW = () => new Date("2026-12-01T12:00:00.000Z");
const scopeOf = (venue: Venue) => ({ actorId: "00000000-0000-4000-8000-000000000003", tenantId: venue.businessId, venueId: venue.venueId });
const uuid = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** One lot with `count` sealed bottles; `placeOf` says which place each one is at. The second place is switched off. */
function venueOf(count: number, placeOf: (n: number, venue: Venue) => string = (_n, venue) => venue.places[0].id): Venue {
  const venue = generateVenue(1, { places: 2, lotsPerPackage: 1 });
  const lot = venue.lots[0];
  venue.lots = [lot];
  venue.balances = [{ lotId: lot.id, accountId: uuid(900_001), placeId: venue.places[0].id, quantity: count, postingVersion: 1, accountActive: true }];
  venue.bottles = Array.from({ length: count }, (_, n): Bottle => ({ id: uuid(n + 1), lotId: lot.id, placeId: placeOf(n + 1, venue),
    status: "sealed", retired: false, stateVersion: 1, remainingMl: lot.identity.volume_ml }));
  return venue;
}
type Answer = { data: unknown; error: unknown };
/** Reads the venue; `answer` may replace what the nth live bottle read gives. */
function reading(venue: Venue, options: Partial<ClientOptions> = {}, answer?: (n: number, real: Answer) => Answer) {
  const { client, rpcCalls } = venueClient(venue, { summary: "missing", live: "present", ...options });
  const tables: string[] = [];
  let reads = 0;
  const rpc = async (fn: string, args: Record<string, unknown>) => {
    const real = await (client as unknown as { rpc: (fn: string, args: unknown) => Promise<Answer> }).rpc(fn, args);
    return answer ? answer(reads++, real) : real;
  };
  const spy = { from: (table: string) => { tables.push(table); return client.from(table as never); }, rpc } as unknown as ReceivingDb;
  return { read: () => readPhysicalStock(spy, scopeOf(venue), NOW), tables, calls: rpcCalls };
}

describe("live bottles read in one answer", () => {
  it("gives the same stock as the bottle view on generated venues, places switched off included", async () => {
    let bottles = 0;
    for (let seed = 1; seed <= 40; seed++) {
      const venue = generateVenue(seed);
      const fast = await reading(venue).read();
      expect(fast).toEqual(await reading(venue, { live: "missing" }).read());
      bottles += fast.bottles.length;
    }
    expect(bottles).toBeGreaterThan(500);
  });
  it("asks once for each of the two reads and never opens the bottle view", async () => {
    const venue = venueOf(2_500), run = reading(venue);
    expect((await run.read()).bottles).toHaveLength(2_500);
    expect(run.tables).not.toContain("pilot_stock_bottles");
    const call = { fn: "pilot_stock_live_bottles", p_business_id: venue.businessId, p_venue_id: venue.venueId, p_cap: 10_000 };
    expect(run.calls).toEqual([call, call]);
  });
  it("reads a venue of exactly 10,000 bottles", async () => {
    expect((await reading(venueOf(10_000)).read()).bottles).toHaveLength(10_000);
  });
  it("refuses 10,001 after one call, before anything else is read", async () => {
    const over = reading(venueOf(10_001));
    await expect(over.read()).rejects.toMatchObject({ name: "StockTooLargeError", message: "stock_projection_too_large" });
    expect(over.calls).toHaveLength(1);
    expect(over.tables).toEqual([]);
  });
  it("counts only the bottles the person may see", async () => {
    const hidden = venueOf(10_500, (n, v) => v.places[n <= 600 ? 1 : 0].id);
    expect((await reading(hidden).read()).bottles).toHaveLength(9_900);
  });
  it("refuses a venue that passes the cap between the two reads", async () => {
    const venue = venueOf(10_000);
    const run = reading(venue, { beforePage: (n) => { if (n === 1) venue.bottles.push({ ...venue.bottles[0], id: uuid(10_001) }); } });
    await expect(run.read()).rejects.toMatchObject({ name: "StockTooLargeError" });
  });
  it("reads again when a bottle changes between the two reads", async () => {
    const venue = venueOf(1_500);
    const run = reading(venue, { beforePage: (n) => { if (n === 1) venue.bottles[1_400].stateVersion += 1; } });
    expect((await run.read()).bottles[1_400].bottle.stateVersion).toBe(2);
    expect(run.calls).toHaveLength(4);
  });
  it("never mixes the two reads when access is lost between them", async () => {
    const venue = venueOf(1_500);
    const run = reading(venue, { beforePage: (n) => { if (n === 1) { venue.bottles = []; venue.balances = []; } } });
    expect(await run.read()).toMatchObject({ bottles: [], lots: [] });
    expect(run.calls).toHaveLength(4);
  });
  it("accepts the same bottles written in another field order", async () => {
    // While 0186 is being applied, one read can come from the view and its repeat from the function.
    const venue = venueOf(3);
    const turned = { count: 3, rows: viewRows(venue).map((row) => Object.fromEntries(Object.entries(row).reverse())) };
    const run = reading(venue, {}, (n, real) => (n === 1 ? { data: turned, error: null } : real));
    expect((await run.read()).bottles).toHaveLength(3);
    expect(run.calls).toHaveLength(2);
  });
  it("accepts a first read from the view and its repeat from the function", async () => {
    const run = reading(venueOf(3), {}, (n, real) => (n === 0 ? { data: null, error: LIVE_BOTTLES_MISSING } : real));
    expect((await run.read()).bottles).toHaveLength(3);
    expect(run.calls).toHaveLength(2);
  });
});

describe("when the live bottle read fails", () => {
  const failing = (error: unknown) => reading(venueOf(2), {}, () => ({ data: null, error }));
  const missingSql = "function public.pilot_stock_live_bottles(p_business_id => uuid, p_venue_id => uuid, p_cap => integer) does not exist";
  it.each([
    ["the API does not know the function", LIVE_BOTTLES_MISSING],
    ["an API that words it differently does not know it", { ...LIVE_BOTTLES_MISSING, message: "No function public.pilot_stock_live_bottles(p_business_id, p_cap, p_venue_id) was found" }],
    ["the database does not know it", { code: "42883", message: missingSql, details: null, hint: "No function matches the given name and argument types. You might need to add explicit type casts." }],
  ])("reads the bottle view when %s", async (_name, error) => {
    const run = failing(error);
    expect((await run.read()).bottles).toHaveLength(2);
    expect(run.tables).toContain("pilot_stock_bottles");
  });
  it.each([
    ["a refused permission", { code: "42501", message: "permission denied for function pilot_stock_live_bottles" }],
    ["a function missing inside it", { code: "42883", message: "function scope_internal.scope_visible(uuid, uuid) does not exist" }],
    ["an operator missing inside it", { code: "42883", message: "operator does not exist: uuid = text" }],
    ["another function missing from the API", { code: "PGRST202", message: LIVE_BOTTLES_MISSING.message.replaceAll("live_bottles", "summary"), hint: null }],
    ["the function under other arguments", { ...LIVE_BOTTLES_MISSING, hint: "Perhaps you meant to call the function public.pilot_stock_live_bottles(p_business_id, p_venue_id)" }],
    ["its name under a code that means something else", { ...LIVE_BOTTLES_MISSING, code: "57014" }],
    ["a missing-function code with no words", { code: "PGRST202" }],
    ["a timeout", { code: "57014", message: "canceling statement due to statement timeout" }],
  ])("reports %s as unavailable and leaves the view alone", async (_name, error) => {
    const run = failing(error);
    await expect(run.read()).rejects.toThrow("stock_read_unavailable");
    expect(run.tables).toEqual([]);
  });
  const good = () => liveAnswer(venueOf(2), 10_000);
  it.each([
    ["nothing", null],
    ["a bare list", []],
    ["fewer rows than it counted", { ...good(), rows: good().rows.slice(1) }],
    ["rows with a count past the cap", { ...good(), count: 10_001 }],
    ["a count further past the cap than it can be", { count: 10_002, rows: [] }],
    ["the same bottle twice", { count: 2, rows: [good().rows[0], good().rows[0]] }],
    ["bottles out of order", { count: 2, rows: [...good().rows].reverse() }],
    ["a row without a bottle", { count: 1, rows: [{}] }],
    ["a finished bottle", { ...good(), rows: good().rows.map((row, n) => (n === 0 ? { ...row, status: "closed", remaining_ml: 0 } : row)) }],
    ["a field it should not have", { ...good(), next: null }],
  ])("refuses an answer with %s", async (_name, data) => {
    const run = reading(venueOf(2), {}, () => ({ data, error: null }));
    await expect(run.read()).rejects.toThrow("stock_read_unavailable");
    expect(run.tables).toEqual([]);
  });
});
