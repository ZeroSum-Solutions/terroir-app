import { describe, expect, it } from "vitest";

import type { BottleHistoryOutput } from "./bottle-history";
import type { DescribeEntityOutput } from "./describe-entity";
import { createReadToolRegistry, TOOL_EVIDENCE_CEILING, UNSEEN_CHECK_MAX_PLACES } from "./index";
import { UNCOUNTED_LABEL, type StockOnHandOutput } from "./stock-on-hand";
import { bottle, bottleRecord, catalogEntry, context, fakePorts, id, identity, lot, NOW, VENUE } from "./fixtures.test-helper";

/**
 * One sealed bottle at a place that has been switched off. The stock reader sees
 * active places only, so stock is empty, while the bottle's own history still
 * shows it. No stock answer may then say there is none on hand.
 */
describe("a bottle at an inactive place, across tools", () => {
  const wine = identity(1);
  const hidden = bottleRecord({ status: "sealed", remainingMl: 750, place: null, identity: null, placeUnavailable: true });
  const { ports, calls } = fakePorts({ bottles: [hidden], catalog: [catalogEntry(1)], stock: { lots: [], bottles: [] }, unseenCount: 1 });
  const registry = createReadToolRegistry(ports);
  const bareNone = /"on hand"|none on hand|on hand: none|no stock of [^"]* at this venue"|"no stock (?!at active places)/i;
  const uncountedRef = (wineId?: string) => ({ kind: "stock_read", id: `${VENUE}:uncounted${wineId ? `:${wineId}` : ""}`,
    label: UNCOUNTED_LABEL, asOf: NOW.toISOString() });
  const countFact = (value: number | string) => ({ label: "tracked bottles at places this read cannot see", value });

  it("bottle_history still shows it, with its place unavailable and its wine id kept", async () => {
    const { data } = await registry.run(context(), "bottle_history", { bottleId: id(501) });
    const history = data as BottleHistoryOutput;
    if (!history.found) throw new Error("expected found");
    expect(history.bottle).toMatchObject({ bottleId: id(501), wineId: wine.wineId, status: "sealed", place: null, placeUnavailable: true });
  });

  it("stock_on_hand finds nothing at active places, and counts the tracked bottle it cannot see", async () => {
    const { data, evidence, truncated, read } = await registry.run(context(), "stock_on_hand", { wineId: wine.wineId });
    const stock = data as StockOnHandOutput;
    expect(stock).toMatchObject({ coverageScope: "active_places", groups: [], uncountedBottles: { count: 1 } });
    expect(evidence).toEqual([uncountedRef(wine.wineId)]);
    expect(truncated).toBe(true);
    expect(read).toBe("empty");
    expect(calls.filter((call) => call.port === "unseen").at(-1)?.args.slice(1)).toEqual([{ wineId: wine.wineId }, []]);
    expect(JSON.stringify(stock)).not.toMatch(bareNone);
  });

  it("the wine description says none at active places, never a bare none on hand", async () => {
    const { data, evidence } = await registry.run(context({ entity: { kind: "wine", id: wine.wineId } }), "screen_describe_entity", {});
    const described = data as DescribeEntityOutput;
    expect(described).toMatchObject({ described: true, coverageScope: "active_places", uncountedBottles: { count: 1 },
      facts: expect.arrayContaining([{ label: "on hand at active places", value: "none" }, countFact(1)]) });
    expect(JSON.stringify([described, evidence])).not.toMatch(bareNone);
    expect(evidence[0]).toMatchObject({ kind: "stock_read", label: expect.stringMatching(/at active places/) });
  });

  it("checks only places the stock read did not see, and stays quiet when the check finds nothing", async () => {
    const seen = fakePorts({ stock: { lots: [lot(1, 1, 2, wine), lot(2, 2, 1, identity(2))], bottles: [bottle(1, 1, 1, "open", 400, wine), bottle(2, 2, 2, "sealed", 750, identity(2))] } });
    const reg = createReadToolRegistry(seen.ports);
    const { data, truncated } = await reg.run(context(), "stock_on_hand", { wineId: wine.wineId });
    expect(seen.calls.find((call) => call.port === "unseen")?.args.slice(1)).toEqual([{ wineId: wine.wineId }, [id(401)]]);
    expect(data).not.toHaveProperty("uncountedBottles");
    expect(truncated).toBe(false);
    await reg.run(context(), "stock_on_hand", {});
    expect(seen.calls.filter((call) => call.port === "unseen").at(-1)?.args.slice(1)).toEqual([{}, [id(401), id(402)]]);
  });

  it("checks a package through its wine, read from the catalog when stock has none of it", async () => {
    const empty = fakePorts({ catalog: [catalogEntry(1)], unseenCount: 2 });
    const { data, truncated } = await createReadToolRegistry(empty.ports).run(context(), "stock_on_hand", { packageId: wine.packageId });
    expect(empty.calls.find((call) => call.port === "unseen")?.args.slice(1)).toEqual([{ wineId: wine.wineId }, []]);
    expect(data).toMatchObject({ groups: [], uncountedBottles: { count: 2 } });
    expect(truncated).toBe(true);
  });

  it("describes a wine known only from a bottle at an unseen place, instead of calling it not found", async () => {
    const only = fakePorts({ unseenCount: 1 });
    const { data, evidence, truncated, read } = await createReadToolRegistry(only.ports)
      .run(context({ entity: { kind: "wine", id: wine.wineId } }), "screen_describe_entity", {});
    expect(data).toEqual({ described: true, kind: "wine", id: wine.wineId, title: "Wine name unavailable",
      coverageScope: "active_places", uncountedBottles: { count: 1 }, facts: [{ label: "on hand at active places", value: "none" },
        countFact(1)] });
    expect(evidence).toEqual([expect.objectContaining({ kind: "stock_read", label: "No stock at active places for this wine" }),
      uncountedRef(wine.wineId)]);
    expect(truncated).toBe(true);
    expect(read).toBe("rows");
  });

  it("keeps the active-place figures beside the flag when stock was found too", async () => {
    const both = fakePorts({ stock: { lots: [lot(1, 1, 2, wine)], bottles: [] }, unseenCount: 4 });
    const reg = createReadToolRegistry(both.ports);
    const stock = await reg.run(context(), "stock_on_hand", { wineId: wine.wineId });
    expect(stock.data).toMatchObject({ uncountedBottles: { count: 4 }, totalsAtActivePlaces: { sealedPackages: 2 },
      groups: [expect.objectContaining({ coverage: "complete", sealedPackages: 2 })] });
    expect(stock.truncated).toBe(true);
    expect(stock.read).toBe("rows");
    expect(stock.evidence.at(-1)).toEqual(uncountedRef(wine.wineId));
    const described = await reg.run(context({ entity: { kind: "wine", id: wine.wineId } }), "screen_describe_entity", {});
    expect(described.data).toMatchObject({ uncountedBottles: { count: 4 },
      facts: expect.arrayContaining([{ label: "sealed packages at active places", value: 2 }, countFact(4)]) });
    expect(described.evidence.at(-1)).toEqual(uncountedRef(wine.wineId));
    expect(described.truncated).toBe(true);
  });

  it("refuses rather than answer when the count fails", async () => {
    const broken = fakePorts({ stock: { lots: [lot(1, 1, 2, wine)], bottles: [] } });
    broken.ports.stock.countUnseenBottles = async () => { throw new Error("synthetic check failure"); };
    const reg = createReadToolRegistry(broken.ports);
    await expect(reg.run(context(), "stock_on_hand", {})).rejects.toThrow();
    await expect(reg.run(context({ entity: { kind: "wine", id: wine.wineId } }), "screen_describe_entity", {})).rejects.toThrow();
  });

  it("counts up to the place ceiling, and above it says the count could not be made, without a request", async () => {
    // Closed bottles hold no stock but prove their place was seen.
    const places = (n: number) => Array.from({ length: n }, (_, i) => bottle(i + 1, i + 1, i + 1, "closed", 0, wine));
    const at = fakePorts({ stock: { lots: [], bottles: places(UNSEEN_CHECK_MAX_PLACES) } });
    const atCeiling = await createReadToolRegistry(at.ports).run(context(), "stock_on_hand", {});
    expect(at.calls.some((call) => call.port === "unseen")).toBe(true);
    expect(atCeiling.data).not.toHaveProperty("uncountedBottles");
    const over = fakePorts({ stock: { lots: [], bottles: places(UNSEEN_CHECK_MAX_PLACES + 1) } });
    const reg = createReadToolRegistry(over.ports);
    const above = await reg.run(context(), "stock_on_hand", {});
    expect(over.calls.some((call) => call.port === "unseen")).toBe(false);
    expect(above.data).toMatchObject({ uncountedBottles: { count: null } });
    expect(above.evidence.at(-1)).toEqual(uncountedRef());
    expect(above.truncated).toBe(true);
  });

  it("names no vintage for a wine when a bottle at an unseen place could be another vintage", async () => {
    const stocked = fakePorts({ stock: { lots: [lot(1, 1, 2, wine)], bottles: [] }, unseenCount: 1 });
    const fromStock = await createReadToolRegistry(stocked.ports)
      .run(context({ entity: { kind: "wine", id: wine.wineId } }), "screen_describe_entity", {});
    expect(fromStock.data).toMatchObject({ described: true, title: "Producer 1 · Cuvee 1" });
    const approved = fakePorts({ catalog: [catalogEntry(1)], unseenCount: 1 });
    const fromApproval = await createReadToolRegistry(approved.ports)
      .run(context({ entity: { kind: "wine", id: wine.wineId } }), "screen_describe_entity", {});
    expect(fromApproval.data).toMatchObject({ described: true, title: "Producer 1 · Cuvee 1" });
  });

  it("says only that the count could not be made when it was skipped above the place ceiling", async () => {
    // 51 closed bottles prove 51 places were seen, so the count is skipped: nothing proves an unseen bottle exists.
    const closed = Array.from({ length: UNSEEN_CHECK_MAX_PLACES + 1 }, (_, i) => bottle(i + 1, i + 1, i + 1, "closed", 0, wine));
    const certain = /\b(?:is|are) at a place|was found|\bexists? at\b|records were left out/i;
    for (const catalog of [[], [catalogEntry(1)]]) {
      const skipped = fakePorts({ stock: { lots: [], bottles: closed }, catalog });
      const registry = createReadToolRegistry(skipped.ports);
      const result = await registry.run(context({ entity: { kind: "wine", id: wine.wineId } }), "screen_describe_entity", {});
      expect(skipped.calls.some((call) => call.port === "unseen")).toBe(false);
      expect(result.data).toMatchObject({ described: true, uncountedBottles: { count: null },
        facts: expect.arrayContaining([countFact("could not be counted")]) });
      expect(result.truncated).toBe(true);
      const descriptions = registry.list(context()).map((tool) => tool.description);
      expect(JSON.stringify([result, descriptions])).not.toMatch(certain);
    }
  });
  it("keeps room for the count's evidence when the stock evidence is full", async () => {
    const lots = Array.from({ length: TOOL_EVIDENCE_CEILING + 20 }, (_, i) => lot(i + 1, 1, 1, wine));
    const full = fakePorts({ stock: { lots, bottles: [] }, unseenCount: 5 });
    const { evidence, truncated } = await createReadToolRegistry(full.ports).run(context(), "stock_on_hand", { wineId: wine.wineId });
    expect(evidence).toHaveLength(TOOL_EVIDENCE_CEILING);
    expect(evidence.at(-1)).toEqual(uncountedRef(wine.wineId));
    expect(truncated).toBe(true);
  });

  it("states whether every read found rows or nothing", async () => {
    const reg = createReadToolRegistry(fakePorts({ catalog: [catalogEntry(1)] }).ports);
    const empty = [
      await reg.run(context(), "stock_on_hand", {}),
      await reg.run(context(), "screen_describe_entity", {}),
      await reg.run(context({ entity: { kind: "wine", id: "not-a-uuid" } }), "screen_describe_entity", {}),
      await reg.run(context(), "bottle_history", { bottleId: id(999) }),
      await reg.run(context(), "receiving_recent", {}),
      await reg.run(context(), "catalog_search", { query: "nothing like this" }),
    ];
    expect(empty.map((result) => result.read)).toEqual(Array(empty.length).fill("empty"));
    const rows = await reg.run(context({ entity: { kind: "wine", id: wine.wineId } }), "screen_describe_entity", {});
    expect(rows.read).toBe("rows");
    expect((await reg.run(context(), "catalog_search", { query: "Producer 1" })).read).toBe("rows");
  });
});
