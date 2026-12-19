import { describe, expect, it } from "vitest";

import type { BottleHistoryOutput } from "./bottle-history";
import type { DescribeEntityOutput } from "./describe-entity";
import { createReadToolRegistry } from "./index";
import type { StockOnHandOutput } from "./stock-on-hand";
import { bottleRecord, catalogEntry, context, fakePorts, id, identity } from "./fixtures.test-helper";

/**
 * One sealed bottle at a place that has been switched off. The stock reader sees
 * active places only, so stock is empty, while the bottle's own history still
 * shows it. No stock answer may then say there is none on hand.
 */
describe("a bottle at an inactive place, across tools", () => {
  const wine = identity(1);
  const hidden = bottleRecord({ status: "sealed", remainingMl: 750, place: null, identity: null, placeUnavailable: true });
  const { ports } = fakePorts({ bottles: [hidden], catalog: [catalogEntry(1)], stock: { lots: [], bottles: [] } });
  const registry = createReadToolRegistry(ports);
  const bareNone = /"on hand"|none on hand|on hand: none|no stock of [^"]* at this venue"/i;

  it("bottle_history still shows it, with its place unavailable and its wine id kept", async () => {
    const { data } = await registry.run(context(), "bottle_history", { bottleId: id(501) });
    const history = data as BottleHistoryOutput;
    if (!history.found) throw new Error("expected found");
    expect(history.bottle).toMatchObject({ bottleId: id(501), wineId: wine.wineId, status: "sealed", place: null, placeUnavailable: true });
  });

  it("stock_on_hand finds nothing, but only at active places", async () => {
    const { data, truncated } = await registry.run(context(), "stock_on_hand", { wineId: wine.wineId });
    const stock = data as StockOnHandOutput;
    expect(stock).toMatchObject({ coverageScope: "active_places", groups: [] });
    expect(truncated).toBe(false);
    expect(JSON.stringify(stock)).not.toMatch(bareNone);
  });

  it("the wine description says none at active places, never a bare none on hand", async () => {
    const { data, evidence } = await registry.run(context({ entity: { kind: "wine", id: wine.wineId } }), "screen_describe_entity", {});
    const described = data as DescribeEntityOutput;
    expect(described).toMatchObject({ described: true, coverageScope: "active_places",
      facts: expect.arrayContaining([{ label: "on hand at active places", value: "none" }]) });
    expect(JSON.stringify([described, evidence])).not.toMatch(bareNone);
    expect(evidence[0]).toMatchObject({ kind: "stock_read", label: expect.stringMatching(/at active places/) });
  });
});
