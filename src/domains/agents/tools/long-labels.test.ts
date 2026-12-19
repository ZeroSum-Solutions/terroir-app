import { describe, expect, it } from "vitest";

import { createReadToolRegistry } from "./index";
import { evidenceRef } from "./labels";
import { bottleRecord, catalogEntry, context, fakePorts, id, identity, lot, bottle, receiptLine } from "./fixtures.test-helper";

/**
 * Evidence labels are clipped at 500 UTF-16 units. A qualifier placed after a
 * long name would be the part cut off, so every qualifier comes first, and a
 * clip never splits a surrogate pair.
 */
const GRAPE = "\u{1F347}"; // two UTF-16 units
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const longWine = { ...identity(1), producerName: GRAPE.repeat(300), wineName: "Cuvée ü" };

function checkClip(label: string) {
  expect(label.length).toBeLessThanOrEqual(500);
  expect(label).not.toMatch(LONE_SURROGATE);
}

describe("long names in evidence labels", () => {
  it("never splits a surrogate pair at the clip boundary", () => {
    for (const lead of ["", "x"]) {
      const { label } = evidenceRef("k", "i", lead + GRAPE.repeat(300), "2026-06-15T00:00:00.000Z");
      checkClip(label);
      expect(label.endsWith("…")).toBe(true);
    }
  });

  it("keeps the active-places qualifier ahead of a long wine title in an absence", async () => {
    const { ports } = fakePorts({ catalog: [catalogEntry(1, { producerName: longWine.producerName, wineName: longWine.wineName })] });
    const { evidence } = await createReadToolRegistry(ports)
      .run(context({ entity: { kind: "wine", id: longWine.wineId } }), "screen_describe_entity", {});
    const absence = evidence.find((ref) => ref.kind === "stock_read");
    expect(absence?.label.startsWith("No stock at active places for ")).toBe(true);
    for (const ref of evidence) checkClip(ref.label);
  });

  it("keeps the qualifier first in every stock, bottle and receipt label", async () => {
    const { ports } = fakePorts({
      stock: { lots: [lot(1, 1, 2, longWine)], bottles: [bottle(1, 1, 1, "open", 300, longWine)] },
      bottles: [bottleRecord({ identity: longWine })],
      receipts: [receiptLine(1, 1, 6, "2026-06-10T10:00:00.000Z", { producerName: longWine.producerName, wineName: longWine.wineName })],
    });
    const registry = createReadToolRegistry(ports);
    const stock = await registry.run(context(), "stock_on_hand", {});
    expect(stock.evidence).toHaveLength(2);
    for (const ref of stock.evidence) expect(ref.label).toMatch(/^(2 sealed · |open, 300 of 750 ml · )/);
    const history = await registry.run(context(), "bottle_history", { bottleId: id(501) });
    expect(history.evidence[0].label.startsWith("open, 450 of 750 ml · ")).toBe(true);
    const received = await registry.run(context(), "receiving_recent", {});
    expect(received.evidence[0].label.startsWith("6 received · ")).toBe(true);
    for (const ref of [...stock.evidence, ...history.evidence, ...received.evidence]) checkClip(ref.label);
  });
});
