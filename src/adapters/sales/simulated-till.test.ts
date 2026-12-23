import { describe, expect, it } from "vitest";
import type { SalesPage, SalesSource } from "@/domains/pilot/sales/source/contract";
import { readAllSales } from "@/domains/pilot/sales/source/read-all";
import { expandServings } from "@/domains/pilot/sales/source/servings";
import { createSimulatedTill, SIMULATED_TILL_ITEMS, SIMULATED_UNKNOWN_ITEM } from "./simulated-till";

const venueId = "10000000-0000-4000-8000-000000000001";
const options = { venueId, seed: "evening-1", serviceDate: "2026-05-01", timeZone: "America/New_York" };
const period = { venueId, from: "2026-05-01T12:00:00Z", to: "2026-05-02T12:00:00Z" };

async function walk(source: SalesSource): Promise<SalesPage[]> {
  const pages: SalesPage[] = [];
  let cursor: string | null = null;
  do {
    const page: SalesPage = await source.listSales({ ...period, cursor });
    pages.push(page);
    cursor = page.nextCursor;
  } while (cursor !== null);
  return pages;
}

describe("the simulated till", () => {
  it.each(["evening-1", "b", "another seed", ""])("has every kind of line for seed %j", async (seed) => {
    const lines = await readAllSales(createSimulatedTill({ ...options, seed }), period);
    const first = lines.filter((line) => line.revision === "r1");
    expect(first.some((line) => line.unit === "glass" && line.quantity === 1 && line.status === "sale")).toBe(true);
    expect(first.some((line) => line.unit === "bottle" && line.status === "sale")).toBe(true);
    expect(first.filter((line) => line.quantity === 2)).toHaveLength(2);
    expect(first.filter((line) => line.status === "void")).toHaveLength(1);
    expect(first.filter((line) => line.status === "refund")).toHaveLength(1);
    const known = new Set<string>(SIMULATED_TILL_ITEMS.map((item) => item.itemKey));
    expect(first.filter((line) => !known.has(line.itemKey)).map((line) => line.itemKey)).toEqual([SIMULATED_UNKNOWN_ITEM.itemKey]);

    const [corrected] = lines.filter((line) => line.revision === "r2");
    const original = first.find((line) => line.sourceEventId === corrected.sourceEventId);
    expect(original).toEqual({ ...corrected, revision: "r1", revisionSequence: 1, quantity: 2 });
    expect(corrected).toMatchObject({ revisionSequence: 2, quantity: 1 });
    // The second glass exists only in the old revision, so a correction must replace the line as a whole.
    const servings = expandServings([original!, corrected]);
    expect(servings.map((serving) => serving.sourceEventId.split("#")[1])).toEqual(["1", "2", "1"]);
    expect(new Set(servings.map((serving) => serving.sourceLineId)).size).toBe(1);
  });

  it("gives the same pages every time, and another evening for another seed or date", async () => {
    const pages = await walk(createSimulatedTill(options));
    expect(await walk(createSimulatedTill(options))).toEqual(pages);
    expect(await walk(createSimulatedTill({ ...options, seed: "evening-2" }))).not.toEqual(pages);
    expect(await walk(createSimulatedTill({ ...options, serviceDate: "2026-05-02" }))).not.toEqual(pages);
  });

  it("delivers a page twice, and the same cursor always gives the same page", async () => {
    const till = createSimulatedTill(options);
    const pages = await walk(till);
    expect(pages[1].lines).toEqual(pages[0].lines);
    const cursor = pages[0].nextCursor;
    expect(await till.listSales({ ...period, cursor })).toEqual(pages[1]);
    expect(await till.listSales({ ...period, cursor })).toEqual(pages[1]);
    const unique = await readAllSales(till, period);
    expect(unique).toHaveLength(pages.flatMap((page) => page.lines).length - pages[0].lines.length);
    expect(await readAllSales(createSimulatedTill({ ...options, pageSize: 1_000 }), period)).toEqual(unique);
  });

  it("never gives two evenings the same line id", async () => {
    const ids = async (change: object) => (await readAllSales(createSimulatedTill({ ...options, ...change }), period)).map((line) => line.sourceEventId);
    const first = new Set(await ids({}));
    for (const change of [{ seed: "evening-2" }, { timeZone: "America/Chicago" }, { currency: "EUR" }]) expect((await ids(change)).filter((id) => first.has(id))).toEqual([]);
  });

  it("keeps ids apart for seeds that a short digest would mix up, and takes the longest seed", async () => {
    const ids = async (seed: string, timeZone = options.timeZone) => (await readAllSales(createSimulatedTill({ ...options, seed, timeZone }), period)).map((line) => line.sourceEventId);
    const first = new Set(await ids("evening-15371-41"));
    expect((await ids("evening-73852-122")).filter((id) => first.has(id))).toEqual([]);
    expect(await ids("%".repeat(40), "America/Argentina/ComodRivadavia")).not.toEqual([]);
    for (const seed of ["x".repeat(41), "a\nb"]) expect(() => createSimulatedTill({ ...options, seed })).toThrow("up to 40 characters");
  });

  it("takes a venue id in capitals and keeps its own copy of the options", async () => {
    const mixed = { ...options, venueId: "ABCDEF00-0000-4000-8000-000000000001" };
    const asked = { ...period, venueId: mixed.venueId };
    const till = createSimulatedTill(mixed);
    const { nextCursor } = await till.listSales({ ...asked, cursor: null });
    mixed.seed = "changed";
    expect((await till.listSales({ ...asked, venueId: asked.venueId.toLowerCase(), cursor: nextCursor })).lines).not.toEqual([]);
    const lower = createSimulatedTill({ ...options, venueId: mixed.venueId.toLowerCase() });
    expect(await readAllSales(lower, asked)).toEqual(await readAllSales(till, asked));
  });

  it("splits a period without losing or repeating a line", async () => {
    const till = createSimulatedTill(options);
    const all = await readAllSales(till, period);
    const middle = all[4].occurredAt;
    const parts = [...await readAllSales(till, { ...period, to: middle }), ...await readAllSales(till, { ...period, from: middle })];
    expect(parts.map((line) => `${line.sourceEventId} ${line.revision}`).sort()).toEqual(all.map((line) => `${line.sourceEventId} ${line.revision}`).sort());
    expect(await till.listSales({ venueId, from: "2020-01-01T00:00:00Z", to: "2020-01-02T00:00:00Z", cursor: null })).toEqual({ lines: [], nextCursor: null });
  });

  it("refuses another venue, a bad period and a cursor it did not give for this period", async () => {
    const till = createSimulatedTill(options);
    const cursor = (await till.listSales({ ...period, cursor: null })).nextCursor;
    await expect(till.listSales({ ...period, venueId: "10000000-0000-4000-8000-000000000002", cursor: null })).rejects.toMatchObject({ code: "wrong_venue" });
    await expect(till.listSales({ ...period, to: period.from, cursor: null })).rejects.toMatchObject({ code: "invalid_request" });
    await expect(till.listSales({ ...period, cursor: "garbage" })).rejects.toMatchObject({ code: "invalid_cursor" });
    await expect(till.listSales({ ...period, to: "2026-05-02T11:00:00Z", cursor })).rejects.toMatchObject({ code: "invalid_cursor" });
    await expect(till.listSales({ ...period, cursor: `${cursor}999` })).rejects.toMatchObject({ code: "invalid_cursor" });
  });
});
