import { describe, expect, it } from "vitest";

import { createReadToolRegistry } from "./index";
import { TOOL_EVIDENCE_CEILING } from "./contract";
import { bottle, context, id, identity, isPlainJson, lot, OTHER_VENUE } from "./fixtures.test-helper";
import { opsPorts, placeRow, type OpsData } from "./ops-fakes.test-helper";
import type { VenueOverviewOutput } from "./venue-overview";

const run = async (data: OpsData, ctx = context()) => {
  const result = await createReadToolRegistry(opsPorts(data).ports).run(ctx, "venue_overview", {});
  return { ...result, data: result.data as VenueOverviewOutput };
};

const places = [
  placeRow(0, "venue", "Main"),
  placeRow(1, "room", "Cellar", { parentId: id(400) }),
  placeRow(2, "room", "Bar", { parentId: id(400) }),
  placeRow(3, "bin", "Rack 1", { parentId: id(401) }),
  placeRow(4, "bin", "Rack 2", { parentId: id(401) }),
  placeRow(5, "bin", "Rack 3", { parentId: id(401), active: false }),
  placeRow(6, "bin", "Shelf", { parentId: id(402) }),
];

describe("venue_overview", () => {
  it("counts rooms and bins by their parent links and cites every place", async () => {
    const { data, evidence, truncated, read } = await run({ places, stock: { lots: [lot(1, 1, 4), lot(2, 2, 2, identity(2))], bottles: [bottle(1, 1, 1, "open", 300)] } });
    expect(data.places).toMatchObject({ complete: true, activeRooms: 2, activeBins: 3 });
    expect(data.places.complete && data.places.rooms.map((room) => [room.name, room.activeBins])).toEqual([["Bar", 1], ["Cellar", 2]]);
    expect(data.stock).toMatchObject({ complete: true, coverageScope: "active_places", sealedPackages: 6, openBottles: 1, openRemainingMl: 300, wines: 2 });
    expect(truncated).toBe(false);
    expect(read).toBe("rows");
    const cited = new Set(evidence.map((ref) => `${ref.kind}:${ref.id}`));
    for (const section of [data.places, data.stock]) if (section.complete) for (const ref of section.evidenceIds) expect(cited.has(ref)).toBe(true);
    // The switched-off bin is left out and never cited.
    expect(evidence.filter((ref) => ref.kind === "place")).toHaveLength(places.length - 1);
    expect(isPlainJson(data)).toBe(true);
  });

  it("answers an empty venue with a cited none, never a bare zero", async () => {
    const { data, evidence, read } = await run({});
    expect(data.places).toMatchObject({ complete: true, activeRooms: 0, activeBins: 0, rooms: [] });
    expect(data.stock).toMatchObject({ complete: true, sealedPackages: 0, openBottles: 0, wines: 0 });
    expect(read).toBe("empty");
    expect(evidence.map((ref) => ref.kind).sort()).toEqual(["places_read", "stock_read"]);
  });

  it.each([[7, { count: 7 }], [null, { count: null }]])("says when bottles are at places it can't see (%s) and keeps them out of the totals", async (unseenCount, said) => {
    const { data, evidence, truncated } = await run({ places, stock: { lots: [lot(1, 1, 4)], bottles: [] }, unseenCount });
    expect(data.uncountedBottles).toEqual(said);
    expect(data.stock).toMatchObject({ complete: true, sealedPackages: 4 });
    expect(evidence.at(-1)).toMatchObject({ kind: "stock_read", label: expect.stringContaining("outside the places") });
    expect(truncated).toBe(true);
  });

  it("refuses when access ended during the read, never an empty venue", async () => {
    await expect(run({ places, accessLost: true })).rejects.toMatchObject({ code: "forbidden" });
  });

  it("leaves out of the uncounted bottles only the places whose bottles it counted", async () => {
    const { ports, calls } = opsPorts({ places, stock: { lots: [lot(1, 3, 1)], bottles: [bottle(1, 1, 3, "sealed", 750)] } });
    await createReadToolRegistry(ports).run(context(), "venue_overview", {});
    const seen = calls.find((call) => call.port === "unseen")!.args[2];
    // Not the other active places: one switched off between the two reads would hide its bottles.
    expect(seen).toEqual([bottle(1, 1, 3, "sealed", 750).locationId]);
    expect(calls.at(-1)?.port).toBe("access");
  });

  it("leaves room for the uncounted bottles under the evidence ceiling", async () => {
    // One "no places" ref and these lots fill the ceiling exactly.
    const lots = Array.from({ length: TOOL_EVIDENCE_CEILING - 1 }, (_, n) => lot(n + 1, 1, 1));
    const full = await run({ stock: { lots, bottles: [] } });
    const cited = await run({ stock: { lots, bottles: [] }, unseenCount: 1 });
    expect(full.data.stock.complete).toBe(true);
    expect(full.evidence).toHaveLength(TOOL_EVIDENCE_CEILING);
    for (const answer of [full, cited]) expect(answer.evidence.length).toBeLessThanOrEqual(TOOL_EVIDENCE_CEILING);
    expect(cited.data).toMatchObject({ stock: { complete: false }, uncountedBottles: { count: 1 } });
  });

  it("gives no figure for a part too large to cite, and says truncated", async () => {
    const many = Array.from({ length: 101 }, (_, n) => placeRow(n, n === 0 ? "venue" : "bin", `Bin ${n}`, { parentId: n === 0 ? null : id(400) }));
    const { data, truncated } = await run({ places: many });
    expect(data.places).toMatchObject({ complete: false });
    expect(JSON.stringify(data.places)).not.toMatch(/\d{2,}/);
    expect(data.stock.complete).toBe(true);
    expect(truncated).toBe(true);
  });

  it("refuses foreign rows, needs can_view_catalog, and carries no money-shaped key", async () => {
    await expect(run({ places: [placeRow(1, "room", "x", { venueId: OTHER_VENUE })] })).rejects.toMatchObject({ code: "scope_mismatch" });
    await expect(run({ places }, context({ capabilities: [] }))).rejects.toMatchObject({ code: "forbidden" });
    await expect(run({ failOps: true })).rejects.toMatchObject({ code: "unavailable" });
    expect(JSON.stringify((await run({ places })).data)).not.toMatch(/cost|price|amount|currency/i);
  });
});
