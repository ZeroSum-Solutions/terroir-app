import { describe, expect, it } from "vitest";

import { createReadToolRegistry } from "./index";
import type { DescribeEntityOutput } from "./describe-entity";
import type { ToolContext } from "./context";
import { bottle, bottleRecord, catalogEntry, context, fakePorts, id, identity, lot, receiptLine } from "./fixtures.test-helper";

type Entity = NonNullable<ToolContext["screen"]["entity"]>;

async function describeOn(entity: Entity | undefined, maxRows = 50) {
  const { ports, calls } = fakePorts({
    bottles: [bottleRecord()],
    catalog: [catalogEntry(1)],
    stock: { lots: [lot(1, 1, 4, identity(1)), lot(2, 2, 2, identity(1))], bottles: [bottle(1, 1, 1, "open", 300, identity(1))] },
    receipts: [receiptLine(1, 1, 6, "2026-06-01T10:00:00.000Z"), receiptLine(1, 2, 12, "2026-06-01T10:00:00.000Z")],
  });
  const result = await createReadToolRegistry(ports).run(context({ entity, maxRows }), "screen_describe_entity", {});
  return { ...result, data: result.data as DescribeEntityOutput, calls };
}

describe("screen_describe_entity", () => {
  it("says so when nothing is on screen, without reading", async () => {
    const { data, calls } = await describeOn(undefined);
    expect(data).toEqual({ described: false, reason: "no_entity" });
    expect(calls).toEqual([]);
  });

  it("describes a bottle from its record", async () => {
    const { data, evidence } = await describeOn({ kind: "bottle", id: id(501) });
    expect(data).toMatchObject({ described: true, kind: "bottle", title: "Producer 1 · Cuvee 1 · 2020 · 750 ml",
      facts: expect.arrayContaining([{ label: "remaining ml", value: 450 }, { label: "place", value: "Rack 1" }]) });
    expect(evidence).toEqual([expect.objectContaining({ kind: "bottle", id: id(501) })]);
  });

  it("describes a package from the approved catalog", async () => {
    const { data, evidence } = await describeOn({ kind: "package", id: identity(1).packageId.toUpperCase() });
    expect(data).toMatchObject({ described: true, kind: "package", facts: expect.arrayContaining([{ label: "volume ml", value: 750 }]) });
    expect(evidence).toEqual([expect.objectContaining({ kind: "catalog_approval", id: id(801) })]);
  });

  it("describes a wine from current stock, with cited totals", async () => {
    const { data, evidence } = await describeOn({ kind: "wine", id: identity(1).wineId });
    expect(data).toMatchObject({ described: true, kind: "wine", title: "Producer 1 · Cuvee 1 · 2020", facts: [
      { label: "sealed packages on hand", value: 6 }, { label: "open bottles", value: 1 }, { label: "places", value: 2 }] });
    expect(evidence).toHaveLength(3);
  });

  it("drops wine totals when places are cut", async () => {
    const { data, truncated } = await describeOn({ kind: "wine", id: identity(1).wineId }, 1);
    expect(truncated).toBe(true);
    if (!data.described) throw new Error("expected described");
    expect(data.facts.some((fact) => typeof fact.value === "number")).toBe(false);
  });

  it("describes a delivery from its receipt lines", async () => {
    const { data, evidence } = await describeOn({ kind: "delivery", id: id(601) });
    expect(data).toMatchObject({ described: true, kind: "delivery", title: "Receipt INV-1",
      facts: expect.arrayContaining([{ label: "packages received", value: 18 }, { label: "wines", value: 2 }]) });
    expect(evidence).toHaveLength(2);
  });

  it("finds nothing for an id outside this venue's records", async () => {
    for (const kind of ["bottle", "package", "wine", "delivery"] as const) {
      const { data, evidence } = await describeOn({ kind, id: id(999) });
      expect(data).toEqual({ described: false, reason: "not_found", kind });
      expect(evidence).toEqual([]);
    }
  });

  it("does not read for a non-id or a count", async () => {
    const junk = await describeOn({ kind: "bottle", id: "../other-venue" });
    expect(junk.data).toEqual({ described: false, reason: "not_found", kind: "bottle" });
    expect(junk.calls).toEqual([]);
    const count = await describeOn({ kind: "count", id: id(1) });
    expect(count.data).toEqual({ described: false, reason: "unsupported_kind", kind: "count" });
  });
});
