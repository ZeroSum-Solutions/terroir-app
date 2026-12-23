import { describe, expect, it } from "vitest";

import { readPhysicalStock } from "@/adapters/pilot/physical-stock";
import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { generateVenue, venueClient, type Bottle, type ClientOptions, type Venue } from "./stock-venue.test-helper";

const NOW = () => new Date("2026-12-01T12:00:00.000Z");
const scopeOf = (venue: Venue) => ({ actorId: "00000000-0000-4000-8000-000000000003", tenantId: venue.businessId, venueId: venue.venueId });
const uuid = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** One lot with `count` sealed bottles; `placeOf` says which place each one is at. */
function venueOf(count: number, placeOf: (n: number, venue: Venue) => string = (_n, venue) => venue.places[0].id): Venue {
  const venue = generateVenue(1, { places: 2, lotsPerPackage: 1 });
  const lot = venue.lots[0];
  venue.lots = [lot];
  venue.balances = [{ lotId: lot.id, accountId: uuid(900_001), placeId: venue.places[0].id, quantity: count, postingVersion: 1, accountActive: true }];
  venue.bottles = Array.from({ length: count }, (_, n): Bottle => ({ id: uuid(n + 1), lotId: lot.id, placeId: placeOf(n + 1, venue),
    status: "sealed", retired: false, stateVersion: 1, remainingMl: lot.identity.volume_ml }));
  return venue;
}
function reading(venue: Venue, options: Partial<ClientOptions> = {}) {
  const { client, rpcCalls } = venueClient(venue, { summary: "missing", live: "present", ...options });
  const tables: string[] = [];
  const spy = { from: (table: string) => { tables.push(table); return client.from(table as never); }, rpc: client.rpc } as unknown as ReceivingDb;
  return { read: () => readPhysicalStock(spy, scopeOf(venue), NOW), tables, calls: rpcCalls };
}

describe("live bottles read through one access check a page", () => {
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
  it("reads every page twice and never opens the bottle view", async () => {
    const run = reading(venueOf(2_500));
    expect((await run.read()).bottles).toHaveLength(2_500);
    expect(run.tables).not.toContain("pilot_stock_bottles");
    expect(run.calls.map((call) => [call.p_after, call.p_limit, call.p_count_to])).toEqual([0, 1].flatMap(() => [
      [null, 1000, 10_000], [uuid(1_000), 1000, null], [uuid(2_000), 1000, null]]));
  });
  it("goes on past a whole page of bottles at a place that is switched off", async () => {
    const venue = venueOf(2_100, (n, v) => v.places[n <= 1_050 ? 1 : 0].id);
    expect((await reading(venue).read()).bottles).toHaveLength(1_050);
  });
  it("refuses a venue over the cap after one page, and counts only the bottles the caller may see", async () => {
    const over = reading(venueOf(10_001));
    await expect(over.read()).rejects.toMatchObject({ name: "StockTooLargeError" });
    expect(over.calls).toHaveLength(1);
    expect(over.tables).toEqual([]);
    const hidden = venueOf(10_500, (n, v) => v.places[n <= 600 ? 1 : 0].id);
    expect((await reading(hidden).read()).bottles).toHaveLength(9_900);
  });
  it("reads again when a bottle on a later page changes between the two reads", async () => {
    const venue = venueOf(1_500);
    const run = reading(venue, { beforePage: (page) => { if (page === 3) venue.bottles[1_400].stateVersion += 1; } });
    expect((await run.read()).bottles[1_400].bottle.stateVersion).toBe(2);
    expect(run.calls).toHaveLength(8);
  });
  it("never returns part of a venue when access is lost between pages", async () => {
    const venue = venueOf(1_500);
    const run = reading(venue, { beforePage: (page) => { if (page === 1) { venue.bottles = []; venue.balances = []; } } });
    expect(await run.read()).toMatchObject({ bottles: [], lots: [] });
    expect(run.calls.length).toBeGreaterThan(3);
  });
});

describe("a live bottle page that can't be trusted", () => {
  const answering = (...answers: unknown[]) => ({ from: () => { throw new Error("the view was read"); },
    rpc: async () => answers.shift() }) as unknown as ReceivingDb;
  const read = (client: ReceivingDb) => readPhysicalStock(client, scopeOf(venueOf(1)), NOW);
  const page = (next: string | null, count: number | null = null) => ({ data: { rows: [], next, count }, error: null });
  it.each([
    ["a failed first page", [{ data: null, error: { code: "57014" } }]],
    ["a function that goes missing after the first page", [page(uuid(5), 9), { data: null, error: { code: "PGRST202" } }]],
    ["a page of the wrong shape", [{ data: [], error: null }]],
    ["a first page without its count", [page(null)]],
  ])("reports %s as unavailable", async (_name, answers) => {
    await expect(read(answering(...answers))).rejects.toThrow("stock_read_unavailable");
  });
  it("refuses a cursor that does not move on", async () => {
    await expect(read(answering(page(uuid(5), 9), page(uuid(5))))).rejects.toThrow("stock_cursor_invalid");
  });
});
