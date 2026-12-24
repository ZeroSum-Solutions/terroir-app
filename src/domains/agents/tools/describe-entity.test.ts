import { describe, expect, it } from "vitest";

import { createReadToolRegistry } from "./index";
import { receiptName } from "./labels";
import type { DescribeEntityOutput } from "./describe-entity";
import type { ToolContext } from "./context";
import {
  bottle, bottleRecord, catalogEntry, context, fakePorts, id, identity, isPlainJson, lot, receiptLine, reversed, type FakeData,
} from "./fixtures.test-helper";

type Entity = NonNullable<ToolContext["screen"]["entity"]>;

const PRICED_REF = "INV-42 — $18 per bottle";

async function describeOn(entity: Entity | undefined, maxRows = 50, data: FakeData = {}, canSeeCost = false) {
  const { ports, calls } = fakePorts({
    bottles: [bottleRecord()],
    catalog: [catalogEntry(1)],
    stock: { lots: [lot(1, 1, 4, identity(1)), lot(2, 2, 2, identity(1))], bottles: [bottle(1, 1, 1, "open", 300, identity(1))] },
    receipts: [receiptLine(1, 1, 6, "2026-06-01T10:00:00.000Z"), receiptLine(1, 2, 12, "2026-06-01T10:00:00.000Z")],
    ...data,
  });
  const result = await createReadToolRegistry(ports).run(context({ entity, maxRows, canSeeCost }), "screen_describe_entity", {});
  return { ...result, data: result.data as DescribeEntityOutput, calls };
}

type FakeCorrection = NonNullable<FakeData["receipts"]>[number]["correction"];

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
    expect(data).toMatchObject({ described: true, kind: "package", coverageScope: "active_places",
      facts: expect.arrayContaining([{ label: "volume ml", value: 750 }]) });
    expect(evidence).toEqual([expect.objectContaining({ kind: "catalog_approval", id: id(801) })]);
  });

  it("describes a wine from current stock, with cited totals", async () => {
    const { data, evidence } = await describeOn({ kind: "wine", id: identity(1).wineId });
    expect(data).toMatchObject({ described: true, kind: "wine", title: "Producer 1 · Cuvee 1 · 2020", facts: [
      { label: "sealed packages at active places", value: 6 }, { label: "open bottles at active places", value: 1 },
      { label: "active places", value: 2 }], coverageScope: "active_places" });
    expect(evidence).toHaveLength(3);
  });

  it("drops wine totals when places are cut", async () => {
    const { data, truncated } = await describeOn({ kind: "wine", id: identity(1).wineId }, 1);
    expect(truncated).toBe(true);
    if (!data.described) throw new Error("expected described");
    expect(data.facts.some((fact) => typeof fact.value === "number")).toBe(false);
    expect(data.facts[0].label).toBe("on hand at active places");
  });

  it("counts places, not package-place groups: a 750 ml and a magnum on one rack are one place", async () => {
    const magnum = identity(1, { packageId: id(209), volumeMl: 1500 });
    const { data } = await describeOn({ kind: "wine", id: identity(1).wineId }, 50,
      { stock: { lots: [lot(1, 1, 4, identity(1)), lot(2, 1, 1, magnum)] } });
    expect(data).toMatchObject({ described: true, title: "Producer 1 · Cuvee 1 · 2020", facts: [
      { label: "sealed packages at active places", value: 5 }, { label: "open bottles at active places", value: 0 },
      { label: "active places", value: 1 }] });
  });

  it("names a wine without a vintage when its packages do not share one", async () => {
    const older = identity(1, { packageId: id(209), vintageYear: 2019 });
    const { data } = await describeOn({ kind: "wine", id: identity(1).wineId }, 50,
      { stock: { lots: [lot(1, 1, 4, identity(1)), lot(2, 1, 1, older)] } });
    expect(data).toMatchObject({ described: true, title: "Producer 1 · Cuvee 1" });
  });

  it("describes an approved wine with nothing on hand, citing the approval and the empty stock read", async () => {
    const { data, evidence, truncated } = await describeOn({ kind: "wine", id: identity(1).wineId }, 50, { stock: { lots: [] } });
    expect(truncated).toBe(false);
    expect(data).toEqual({ described: true, kind: "wine", id: identity(1).wineId, title: "Producer 1 · Cuvee 1 · 2020",
      coverageScope: "active_places", facts: [{ label: "on hand at active places", value: "none" },
        { label: "approved at this venue", value: "yes" }, { label: "approved packages", value: 1 }] });
    expect(evidence.map((ref) => ref.kind)).toEqual(["stock_read", "catalog_approval"]);
    expect(evidence[0].label).toBe("No stock at active places for Producer 1 · Cuvee 1 · 2020");
  });

  it("still finds an approved wine with nothing on hand at maxRows 1, without totals it cannot cite", async () => {
    const { data, evidence } = await describeOn({ kind: "wine", id: identity(1).wineId }, 1,
      { stock: { lots: [] }, catalog: [catalogEntry(1), catalogEntry(1, { approvalId: id(899), packageId: id(299) })] });
    expect(data).toMatchObject({ described: true, facts: [{ label: "on hand at active places", value: "none" }, { label: "approved at this venue", value: "yes" }] });
    expect(evidence.map((ref) => ref.kind)).toEqual(["stock_read", "catalog_approval"]);
  });

  it("describes a delivery from its receipt lines", async () => {
    const { data, evidence } = await describeOn({ kind: "delivery", id: id(601) }, 50, {}, true);
    expect(data).toMatchObject({ described: true, kind: "delivery", title: "Receipt INV-1 · 00000000",
      facts: expect.arrayContaining([{ label: "packages received", value: 18 }, { label: "wines", value: 2 }]) });
    expect(evidence).toHaveLength(2);
  });

  it("never shows a typed receipt reference without cost visibility", async () => {
    const receipts = [receiptLine(1, 1, 6, "2026-06-01T10:00:00.000Z", { sourceRef: PRICED_REF })];
    const hidden = await describeOn({ kind: "delivery", id: id(601) }, 50, { receipts });
    expect(hidden.data).toMatchObject({ title: "Receipt received 2026-06-01 UTC · 00000000" });
    expect(JSON.stringify([hidden.data, hidden.evidence])).not.toMatch(/INV-42|\$18/);
    const shown = await describeOn({ kind: "delivery", id: id(601) }, 50, { receipts }, true);
    expect(shown.data).toMatchObject({ title: `Receipt ${PRICED_REF} · 00000000` });
  });

  it("tells who corrected a delivery, their note and what became of the count", async () => {
    const line = reversed(receiptLine(1, 1, 6, "2026-06-01T10:00:00.000Z"), 1, "2026-06-03T09:00:00.000Z");
    const about = (correction: FakeCorrection) => describeOn({ kind: "delivery", id: id(601) }, 50, { receipts: [{ ...line, correction }] });
    const known = await about({ note: { reason: "Wrong wine", by: "you", countedPackages: 5, countKept: false }, carriedPackages: null });
    expect(known.data).toMatchObject({ facts: expect.arrayContaining([{ label: "corrected by", value: "you" }, { label: "correction note", value: "Wrong wine" },
      { label: "packages counted before the correction", value: 5 }, { label: "that count", value: "set aside" }]) });
    const unread = await about("unread");
    expect(unread.data).toMatchObject({ facts: expect.arrayContaining([{ label: "who corrected it and why", value: "could not be read" }]) }); expect(unread.truncated).toBe(true);
    const standing = await describeOn({ kind: "delivery", id: id(601) }, 50, { receipts: [{ ...receiptLine(1, 1, 6, "2026-06-01T10:00:00.000Z"), correction: "unread" }] });
    expect(standing.data).toMatchObject({ facts: expect.arrayContaining([{ label: "count carried over from the replaced receipt", value: "could not be read" }]) });
    expect(JSON.stringify(standing.data)).not.toContain("who corrected it");
  });

  it("cites a reversed delivery's reversal at the time it happened", async () => {
    const receipts = [reversed(receiptLine(1, 1, 6, "2026-06-01T10:00:00.000Z"), 1, "2026-06-03T09:00:00.000Z")];
    const { data, evidence } = await describeOn({ kind: "delivery", id: id(601) }, 50, { receipts });
    expect(data).toMatchObject({ facts: expect.arrayContaining([{ label: "received at", value: "2026-06-01T10:00:00.000Z" },
      { label: "reversed at", value: "2026-06-03T09:00:00.000Z" }]) });
    expect(evidence).toEqual([expect.objectContaining({ kind: "receipt_line", asOf: "2026-06-01T10:00:00.000Z" }),
      expect.objectContaining({ kind: "receipt_reversal", id: id(1201), asOf: "2026-06-03T09:00:00.000Z" })]);
  });

  it("names two receipts received on one day apart, by a short id and a UTC date", async () => {
    const first = "a1b2c3d4-0000-4000-8000-000000000601", second = "e5f6a7b8-0000-4000-8000-000000000602";
    const receipts = [receiptLine(1, 1, 6, "2026-06-01T08:00:00.000Z", { receiptId: first }),
      receiptLine(2, 2, 3, "2026-06-01T21:00:00.000Z", { receiptId: second })];
    const titles: string[] = [];
    for (const receipt of [first, second]) {
      const { data } = await describeOn({ kind: "delivery", id: receipt }, 50, { receipts });
      if (!data.described) throw new Error("expected described");
      titles.push(data.title);
    }
    expect(titles).toEqual(["Receipt received 2026-06-01 UTC · a1b2c3d4", "Receipt received 2026-06-01 UTC · e5f6a7b8"]);
    // A stored time with an offset is labelled by its UTC date, never by its local date text.
    expect(receiptName({ receiptId: first, sourceRef: "INV-1", receivedAt: "2026-06-01T23:30:00-02:00" }, false))
      .toBe("Receipt received 2026-06-02 UTC · a1b2c3d4");
    expect(receiptName({ receiptId: first, sourceRef: "INV-1", receivedAt: "2026-06-01T23:30:00-02:00" }, true))
      .toBe("Receipt INV-1 · a1b2c3d4");
  });

  it("never names a vintage from an incomplete approval read: 99 of 100 shown, the omitted one is 2019", async () => {
    const catalog = Array.from({ length: 100 }, (_, i) => catalogEntry(1, { approvalId: id(10_000 + i), packageId: id(20_000 + i),
      vintageYear: i === 99 ? 2019 : 2020 }));
    const { data, evidence, truncated } = await describeOn({ kind: "wine", id: identity(1).wineId }, 100, { stock: { lots: [] }, catalog });
    expect(truncated).toBe(true);
    expect(evidence).toHaveLength(100);
    expect(data).toMatchObject({ described: true, title: "Producer 1 · Cuvee 1" });
    // Each approval's own label names its own package's vintage; the wine's title and the stock read do not.
    expect(evidence[0].kind).toBe("stock_read");
    expect(JSON.stringify([data, evidence[0]])).not.toMatch(/2020|2019/);
  });

  it("never names a vintage from a cut stock read", async () => {
    const { data, truncated } = await describeOn({ kind: "wine", id: identity(1).wineId }, 1);
    expect(truncated).toBe(true);
    expect(data).toMatchObject({ described: true, title: "Producer 1 · Cuvee 1" });
  });

  it("says a bottle's place is unavailable, without inventing one, when only its place row is missing", async () => {
    const record = bottleRecord({ place: null, identity: null, placeUnavailable: true });
    const { data, evidence } = await describeOn({ kind: "bottle", id: id(501) }, 50, { bottles: [record] });
    expect(data).toMatchObject({ described: true, title: "Tracked bottle · Wine name unavailable",
      facts: expect.arrayContaining([{ label: "place", value: "unavailable" }, { label: "wine id", value: id(101) }]) });
    expect(JSON.stringify([data, evidence])).not.toMatch(/wine unknown/i);
    expect(JSON.stringify(data)).not.toMatch(/Rack/);
  });

  it("returns plain JSON only, for every kind", async () => {
    for (const kind of ["bottle", "package", "wine", "delivery"] as const) {
      const entityId = { bottle: id(501), package: identity(1).packageId, wine: identity(1).wineId, delivery: id(601) }[kind];
      const { data, evidence } = await describeOn({ kind, id: entityId });
      expect(isPlainJson(data) && isPlainJson(evidence)).toBe(true);
      expect(JSON.parse(JSON.stringify({ data, evidence }))).toEqual({ data, evidence });
    }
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
