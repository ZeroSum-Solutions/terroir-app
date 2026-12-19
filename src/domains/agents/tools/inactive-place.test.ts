import { describe, expect, it } from "vitest";

import type { BottleHistoryOutput } from "./bottle-history";
import type { DescribeEntityOutput } from "./describe-entity";
import { createReadToolRegistry, UNSEEN_CHECK_MAX_PLACES } from "./index";
import type { StockOnHandOutput } from "./stock-on-hand";
import { bottle, bottleRecord, catalogEntry, context, fakePorts, id, identity, lot } from "./fixtures.test-helper";

/**
 * One sealed bottle at a place that has been switched off. The stock reader sees
 * active places only, so stock is empty, while the bottle's own history still
 * shows it. No stock answer may then say there is none on hand.
 */
describe("a bottle at an inactive place, across tools", () => {
  const wine = identity(1);
  const hidden = bottleRecord({ status: "sealed", remainingMl: 750, place: null, identity: null, placeUnavailable: true });
  const { ports, calls } = fakePorts({ bottles: [hidden], catalog: [catalogEntry(1)], stock: { lots: [], bottles: [] }, unseenBottle: true });
  const registry = createReadToolRegistry(ports);
  const bareNone = /"on hand"|none on hand|on hand: none|no stock of [^"]* at this venue"|"no stock (?!at active places)/i;

  it("bottle_history still shows it, with its place unavailable and its wine id kept", async () => {
    const { data } = await registry.run(context(), "bottle_history", { bottleId: id(501) });
    const history = data as BottleHistoryOutput;
    if (!history.found) throw new Error("expected found");
    expect(history.bottle).toMatchObject({ bottleId: id(501), wineId: wine.wineId, status: "sealed", place: null, placeUnavailable: true });
  });

  it("stock_on_hand finds nothing at active places, and says an uncounted bottle exists", async () => {
    const { data, truncated } = await registry.run(context(), "stock_on_hand", { wineId: wine.wineId });
    const stock = data as StockOnHandOutput;
    expect(stock).toMatchObject({ coverageScope: "active_places", groups: [], uncountedBottlesPossible: true });
    expect(truncated).toBe(true);
    expect(calls.filter((call) => call.port === "unseen").at(-1)?.args.slice(1)).toEqual([{ wineId: wine.wineId }, []]);
    expect(JSON.stringify(stock)).not.toMatch(bareNone);
  });

  it("the wine description says none at active places, never a bare none on hand", async () => {
    const { data, evidence } = await registry.run(context({ entity: { kind: "wine", id: wine.wineId } }), "screen_describe_entity", {});
    const described = data as DescribeEntityOutput;
    expect(described).toMatchObject({ described: true, coverageScope: "active_places", uncountedBottlesPossible: true,
      facts: expect.arrayContaining([{ label: "on hand at active places", value: "none" }]) });
    expect(JSON.stringify([described, evidence])).not.toMatch(bareNone);
    expect(evidence[0]).toMatchObject({ kind: "stock_read", label: expect.stringMatching(/at active places/) });
  });

  it("checks only places the stock read did not see, and stays quiet when the check finds nothing", async () => {
    const seen = fakePorts({ stock: { lots: [lot(1, 1, 2, wine), lot(2, 2, 1, identity(2))], bottles: [bottle(1, 1, 1, "open", 400, wine), bottle(2, 2, 2, "sealed", 750, identity(2))] } });
    const reg = createReadToolRegistry(seen.ports);
    const { data, truncated } = await reg.run(context(), "stock_on_hand", { wineId: wine.wineId });
    expect(seen.calls.find((call) => call.port === "unseen")?.args.slice(1)).toEqual([{ wineId: wine.wineId }, [id(401)]]);
    expect(data).not.toHaveProperty("uncountedBottlesPossible");
    expect(truncated).toBe(false);
    await reg.run(context(), "stock_on_hand", {});
    expect(seen.calls.filter((call) => call.port === "unseen").at(-1)?.args.slice(1)).toEqual([{}, [id(401), id(402)]]);
  });

  it("checks a package through its wine, read from the catalog when stock has none of it", async () => {
    const empty = fakePorts({ catalog: [catalogEntry(1)], unseenBottle: true });
    const { data, truncated } = await createReadToolRegistry(empty.ports).run(context(), "stock_on_hand", { packageId: wine.packageId });
    expect(empty.calls.find((call) => call.port === "unseen")?.args.slice(1)).toEqual([{ wineId: wine.wineId }, []]);
    expect(data).toMatchObject({ groups: [], uncountedBottlesPossible: true });
    expect(truncated).toBe(true);
  });

  it("describes a wine known only from a bottle at an unseen place, instead of calling it not found", async () => {
    const only = fakePorts({ unseenBottle: true });
    const { data, evidence, truncated } = await createReadToolRegistry(only.ports)
      .run(context({ entity: { kind: "wine", id: wine.wineId } }), "screen_describe_entity", {});
    expect(data).toEqual({ described: true, kind: "wine", id: wine.wineId, title: "Wine name unavailable",
      coverageScope: "active_places", uncountedBottlesPossible: true, facts: [{ label: "on hand at active places", value: "none" },
        { label: "uncounted bottles", value: "a tracked bottle of this wine may be at a place this read cannot see" }] });
    expect(evidence).toEqual([expect.objectContaining({ kind: "stock_read", label: "No stock at active places for this wine" })]);
    expect(truncated).toBe(true);
  });

  it("keeps the active-place figures beside the flag when stock was found too", async () => {
    const both = fakePorts({ stock: { lots: [lot(1, 1, 2, wine)], bottles: [] }, unseenBottle: true });
    const reg = createReadToolRegistry(both.ports);
    const stock = await reg.run(context(), "stock_on_hand", { wineId: wine.wineId });
    expect(stock.data).toMatchObject({ uncountedBottlesPossible: true, totalsAtActivePlaces: { sealedPackages: 2 },
      groups: [expect.objectContaining({ coverage: "complete", sealedPackages: 2 })] });
    expect(stock.truncated).toBe(true);
    const described = await reg.run(context({ entity: { kind: "wine", id: wine.wineId } }), "screen_describe_entity", {});
    expect(described.data).toMatchObject({ uncountedBottlesPossible: true,
      facts: expect.arrayContaining([{ label: "sealed packages at active places", value: 2 },
        { label: "uncounted bottles", value: "a tracked bottle of this wine may be at a place this read cannot see" }]) });
    expect(described.truncated).toBe(true);
  });

  it("refuses rather than answer when the unseen-bottle check fails", async () => {
    const broken = fakePorts({ stock: { lots: [lot(1, 1, 2, wine)], bottles: [] } });
    broken.ports.stock.findUnseenBottle = async () => { throw new Error("synthetic check failure"); };
    const reg = createReadToolRegistry(broken.ports);
    await expect(reg.run(context(), "stock_on_hand", {})).rejects.toThrow();
    await expect(reg.run(context({ entity: { kind: "wine", id: wine.wineId } }), "screen_describe_entity", {})).rejects.toThrow();
  });

  it("checks up to the place ceiling, and above it says uncounted bottles are possible without the check", async () => {
    // Closed bottles hold no stock but prove their place was seen.
    const places = (n: number) => Array.from({ length: n }, (_, i) => bottle(i + 1, i + 1, i + 1, "closed", 0, wine));
    const at = fakePorts({ stock: { lots: [], bottles: places(UNSEEN_CHECK_MAX_PLACES) } });
    const atCeiling = await createReadToolRegistry(at.ports).run(context(), "stock_on_hand", {});
    expect(at.calls.some((call) => call.port === "unseen")).toBe(true);
    expect(atCeiling.data).not.toHaveProperty("uncountedBottlesPossible");
    const over = fakePorts({ stock: { lots: [], bottles: places(UNSEEN_CHECK_MAX_PLACES + 1) } });
    const reg = createReadToolRegistry(over.ports);
    const above = await reg.run(context(), "stock_on_hand", {});
    expect(over.calls.some((call) => call.port === "unseen")).toBe(false);
    expect(above.data).toMatchObject({ uncountedBottlesPossible: true });
    expect(above.truncated).toBe(true);
  });

  it("names no vintage for a wine when a bottle at an unseen place could be another vintage", async () => {
    const stocked = fakePorts({ stock: { lots: [lot(1, 1, 2, wine)], bottles: [] }, unseenBottle: true });
    const fromStock = await createReadToolRegistry(stocked.ports)
      .run(context({ entity: { kind: "wine", id: wine.wineId } }), "screen_describe_entity", {});
    expect(fromStock.data).toMatchObject({ described: true, title: "Producer 1 · Cuvee 1" });
    const approved = fakePorts({ catalog: [catalogEntry(1)], unseenBottle: true });
    const fromApproval = await createReadToolRegistry(approved.ports)
      .run(context({ entity: { kind: "wine", id: wine.wineId } }), "screen_describe_entity", {});
    expect(fromApproval.data).toMatchObject({ described: true, title: "Producer 1 · Cuvee 1" });
  });

  it("says only that a bottle may be unseen when the check was skipped above the place ceiling", async () => {
    // 51 closed bottles prove 51 places were seen, so the check is skipped: nothing proves an unseen bottle exists.
    const closed = Array.from({ length: UNSEEN_CHECK_MAX_PLACES + 1 }, (_, i) => bottle(i + 1, i + 1, i + 1, "closed", 0, wine));
    const certain = /\b(?:is|are) at a place|was found|\bexists? at\b|records were left out/i;
    for (const catalog of [[], [catalogEntry(1)]]) {
      const skipped = fakePorts({ stock: { lots: [], bottles: closed }, catalog });
      const registry = createReadToolRegistry(skipped.ports);
      const result = await registry.run(context({ entity: { kind: "wine", id: wine.wineId } }), "screen_describe_entity", {});
      expect(skipped.calls.some((call) => call.port === "unseen")).toBe(false);
      expect(result.data).toMatchObject({ described: true, uncountedBottlesPossible: true, facts: expect.arrayContaining([
        { label: "uncounted bottles", value: "a tracked bottle of this wine may be at a place this read cannot see" }]) });
      expect(result.truncated).toBe(true);
      const descriptions = registry.list(context()).map((tool) => tool.description);
      expect(JSON.stringify([result, descriptions])).not.toMatch(certain);
    }
  });
});
