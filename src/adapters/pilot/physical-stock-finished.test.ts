import { describe, expect, it } from "vitest";
import { createInventoryCsv, type ExportPlace } from "@/domains/custody/inventory-export";
import { createCountPlan } from "@/domains/custody/count-plan";
import { projectPhysicalStockRow, readPhysicalStock } from "./physical-stock";
import type { ReceivingDb } from "./receiving-catalog";
import { generateVenue, venueClient, viewRows, balanceRows, type Bottle, type Venue } from "./stock-query/stock-venue.test-helper";

const ACTOR = "00000000-0000-4000-8000-000000000003", USER = "00000000-0000-4000-8000-000000000004";
const scopeOf = (venue: Venue) => ({ actorId: ACTOR, tenantId: venue.businessId, venueId: venue.venueId });
const NOW = new Date("2026-12-01T12:00:00.000Z");
const now = () => NOW;
const read = (venue: Venue, finishedIds: string[] = []) => readPhysicalStock(venueClient(venue, { summary: "missing" }).client, scopeOf(venue), now, finishedIds);
const uuid = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const workspace = (venue: Venue, stock: Awaited<ReturnType<typeof read>>) => ({ ...stock, actorUserId: USER, scope: scopeOf(venue),
  context: { businessName: "Business", venueName: "Venue" } });

/** One lot at one active place, holding exactly the bottles asked for. */
function oneLotVenue(counts: Partial<Record<Bottle["status"], number>>, packages = counts.sealed ?? 0): Venue {
  const venue = generateVenue(1, { places: 1, inactivePlace: false, lotsPerPackage: 1 });
  const lot = venue.lots[0], place = venue.places[0];
  let n = 0;
  venue.lots = [lot];
  venue.balances = [{ lotId: lot.id, accountId: uuid(900_001), placeId: place.id, quantity: packages, postingVersion: 1, accountActive: true }];
  venue.bottles = (["sealed", "open", "closed"] as const).flatMap((status) => Array.from({ length: counts[status] ?? 0 }, (): Bottle => ({
    id: uuid(++n), lotId: lot.id, placeId: place.id, status, retired: false, stateVersion: 1,
    remainingMl: status === "closed" ? 0 : status === "open" ? 100 : lot.identity.volume_ml })));
  return venue;
}
/** What the reader did before finished bottles left it: every unretired bottle a row, counted per lot. */
function materializedBefore(venue: Venue): Map<string, number> {
  const counts = new Map<string, number>();
  for (const row of viewRows(venue)) counts.set(row.lot_id, (counts.get(row.lot_id) ?? 0) + 1);
  return counts;
}
const placesOf = (venue: Venue): ExportPlace[] => venue.places.filter((place) => place.active).map((place) => ({ id: place.id, tenantId: venue.businessId,
  venueId: venue.venueId, parentId: null, kind: "venue" as const, name: place.label }));

describe("live stock read past ten thousand finished bottles", () => {
  it("reads 200 live bottles beside 12,000 finished ones, for the screens and the export", async () => {
    const venue = oneLotVenue({ sealed: 150, open: 50, closed: 12_000 });
    const stock = await read(venue);
    expect(stock.bottles).toHaveLength(200);
    expect(stock.bottles.some((row) => row.bottle.status === "closed")).toBe(false);
    expect(stock.lots).toMatchObject([{ packageCount: 150, materializedCount: 12_200 }]);
    expect(createCountPlan(workspace(venue, stock), () => crypto.randomUUID(), NOW.toISOString()).targets.filter((target) => target.disposition === "planned")).toHaveLength(51);
    expect(createInventoryCsv(workspace(venue, stock), placesOf(venue)).csv).toContain("Venue");
  });
  it("refuses live stock past the cap by name, apart from a failed read", async () => {
    await expect(read(oneLotVenue({ sealed: 10_001 }))).rejects.toMatchObject({ name: "StockTooLargeError", message: "stock_projection_too_large" });
    await expect(read(oneLotVenue({ sealed: 10_000 }))).resolves.toMatchObject({ lots: [{ materializedCount: 10_000 }] });
  });
});

describe("tracked bottles per lot", () => {
  it("matches the count of every unretired bottle on generated venues", async () => {
    let finishedOnly = 0, lots = 0;
    for (let seed = 1; seed <= 60; seed++) {
      const venue = generateVenue(seed);
      const before = materializedBefore(venue), stock = await read(venue);
      const live = new Set(stock.bottles.map((row) => row.bottle.lotId));
      expect(stock.lots.map((lot) => [lot.lotId, lot.materializedCount])).toEqual(balanceRows(venue).map((row) => [row.lot_id,
        // A lot at zero whose every bottle retired is still a set-up one.
        before.get(row.lot_id) ?? (row.quantity === 0 && venue.bottles.some((b) => b.lotId === row.lot_id) ? 1 : 0)]));
      lots += stock.lots.length;
      finishedOnly += stock.lots.filter((lot) => lot.materializedCount > 0 && !live.has(lot.lotId)).length;
    }
    expect(lots).toBeGreaterThan(500);
    expect(finishedOnly).toBeGreaterThan(0);
  });
  it("still counts a lot whose bottles are all finished, so it is not offered for setup and Count can plan it", async () => {
    const venue = oneLotVenue({ closed: 6 });
    const stock = await read(venue);
    expect(stock).toMatchObject({ bottles: [], lots: [{ packageCount: 0, materializedCount: 6 }] });
    const plan = createCountPlan(workspace(venue, stock), () => crypto.randomUUID(), NOW.toISOString());
    expect(plan.targets).toMatchObject([{ kind: "lot", disposition: "planned" }]);
    expect((await read(oneLotVenue({}, 6))).lots).toMatchObject([{ packageCount: 6, materializedCount: 0 }]);
  });
  it("never counts fewer than the open bottles on screen when the opened balance is hidden", async () => {
    const venue = oneLotVenue({ open: 2 });
    const { client } = venueClient(venue, { summary: "missing" });
    const hidden = { rpc: client.rpc, from: (table: string) => {
      const query = (client as unknown as { from: (t: string) => Record<string, (...args: unknown[]) => unknown> }).from(table), narrow = query.in;
      query.in = (column, values) => narrow(column, column === "account.kind" ? ["available_sealed"] : values);
      return query;
    } } as unknown as ReceivingDb;
    expect((await readPhysicalStock(hidden, scopeOf(venue), now)).lots).toMatchObject([{ materializedCount: 2 }]);
  });
});

describe("finished bottles asked for by id", () => {
  it("adds only the finished ones named, and counts them once", async () => {
    const venue = oneLotVenue({ sealed: 1, open: 1, closed: 5 });
    const finished = venue.bottles.filter((b) => b.status === "closed"), open = venue.bottles.find((b) => b.status === "open")!;
    const stock = await read(venue, [finished[0].id, open.id, uuid(999)]);
    expect(stock.bottles.map((row) => [row.bottle.bottleId, row.bottle.status]).sort()).toEqual(
      [[venue.bottles[0].id, "sealed"], [open.id, "open"], [finished[0].id, "closed"]].sort());
    expect(stock.lots[0].materializedCount).toBe(7);
  });
  it("leaves out a retired one", async () => {
    const venue = oneLotVenue({ closed: 2 });
    venue.bottles[0].retired = true;
    expect((await read(venue, venue.bottles.map((b) => b.id))).bottles.map((row) => row.bottle.bottleId)).toEqual([venue.bottles[1].id]);
  });
});

describe("a bottle that changes between the two reads", () => {
  /** Runs `change` before the nth query on the bottles view. Each live read is two pages, the last one empty. */
  function changing(venue: Venue, at: number, change: () => void) {
    const { client } = venueClient(venue, { summary: "missing" });
    let queries = 0;
    return { queries: () => queries, client: { rpc: client.rpc, from: (table: string) => {
      if (table === "pilot_stock_bottles" && ++queries === at) change();
      return client.from(table as never);
    } } as unknown as ReceivingDb };
  }
  it.each([["finished", "closed", 1], ["poured from", "open", 2]] as const)("reads again when one is %s", async (_word, status, left) => {
    const venue = oneLotVenue({ open: 2 });
    const target = venue.bottles[0];
    const db = changing(venue, 3, () => { target.status = status; target.remainingMl = status === "closed" ? 0 : 50; target.stateVersion += 1; });
    const stock = await readPhysicalStock(db.client, scopeOf(venue), now);
    expect(db.queries()).toBe(8);
    expect(stock.bottles).toHaveLength(left);
    expect(stock.lots[0].materializedCount).toBe(2);
  });
  it("reads again when a named one is finished partway through a read, instead of listing it twice", async () => {
    const venue = oneLotVenue({ open: 2 });
    const target = venue.bottles[0];
    const db = changing(venue, 3, () => { target.status = "closed"; target.remainingMl = 0; target.stateVersion += 1; });
    const stock = await readPhysicalStock(db.client, scopeOf(venue), now, [target.id]);
    expect(stock.bottles.map((row) => row.bottle.status).sort()).toEqual(["closed", "open"]);
    expect(new Set(stock.bottles.map((row) => row.bottle.bottleId)).size).toBe(2);
  });
});

it("exports the same file as when finished bottles were read as rows", async () => {
  let rows = 0;
  for (let seed = 1; seed <= 20; seed++) {
    const venue = generateVenue(seed, { inactivePlace: false });
    // The export needs a sealed balance wherever a bottle sits, as the ledger always has.
    for (const balance of venue.balances) balance.accountActive = true;
    const stock = await read(venue), full = viewRows(venue).map((row) => projectPhysicalStockRow(row, scopeOf(venue)));
    expect(full.length).toBeGreaterThan(stock.bottles.length);
    const after = createInventoryCsv(workspace(venue, stock), placesOf(venue));
    expect(after).toEqual(createInventoryCsv({ ...workspace(venue, stock), bottles: full }, placesOf(venue)));
    rows += after.rowCount;
  }
  expect(rows).toBeGreaterThan(100);
});
