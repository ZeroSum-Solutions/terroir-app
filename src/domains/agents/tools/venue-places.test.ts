import { describe, expect, it } from "vitest";

import { createReadToolRegistry } from "./index";
import { context, id, isPlainJson, OTHER_VENUE } from "./fixtures.test-helper";
import { opsPorts, placeRow, type OpsData } from "./ops-fakes.test-helper";
import type { VenuePlacesOutput } from "./venue-places";

const run = async (data: OpsData, ctx = context()) => {
  const result = await createReadToolRegistry(opsPorts(data).ports).run(ctx, "venue_places", {});
  return { ...result, data: result.data as VenuePlacesOutput };
};

const places = [
  placeRow(3, "bin", "Rack 2", { parentId: id(401) }),
  placeRow(0, "venue", "Main"),
  placeRow(2, "room", "Bar", { parentId: id(400) }),
  placeRow(1, "room", "Cellar", { parentId: id(400) }),
  placeRow(4, "bin", "Rack 1", { parentId: id(401) }),
  placeRow(5, "bin", "Old rack", { parentId: id(401), active: false }),
];

describe("venue_places", () => {
  it("lists active places, venue then rooms then bins, with parents and cited records", async () => {
    const { data, evidence, truncated } = await run({ places, permissions: { managePlaces: true, placeSealed: false } });
    expect(data.places.map((place) => place.name)).toEqual(["Main", "Bar", "Cellar", "Rack 1", "Rack 2"]);
    expect(data.places.find((place) => place.name === "Rack 1")?.parentId).toBe(id(401));
    expect(data.youCan).toEqual({ addPlaces: true, moveSealedBottles: false });
    expect(truncated).toBe(false);
    const cited = new Set(evidence.map((ref) => `${ref.kind}:${ref.id}`));
    for (const place of data.places) for (const ref of place.evidenceIds) expect(cited.has(ref)).toBe(true);
    expect(JSON.stringify(data)).not.toMatch(/Old rack/);
    expect(isPlainJson(data)).toBe(true);
  });

  it("leaves what the person can do out when the grants were not read", async () => {
    expect((await run({ places })).data).not.toHaveProperty("youCan");
  });

  it("marks a cut list truncated, and says empty for a venue with no places", async () => {
    const cut = await run({ places }, context({ maxRows: 2 }));
    expect(cut.data.places).toHaveLength(2);
    expect(cut.truncated).toBe(true);
    const none = await run({});
    expect(none).toMatchObject({ read: "empty", truncated: false });
  });

  it("needs can_view_catalog, refuses a foreign row, and carries no money-shaped key", async () => {
    await expect(run({ places }, context({ capabilities: [] }))).rejects.toMatchObject({ code: "forbidden" });
    await expect(run({ places: [placeRow(1, "room", "x", { venueId: OTHER_VENUE })] })).rejects.toMatchObject({ code: "scope_mismatch" });
    await expect(run({ failOps: true })).rejects.toMatchObject({ code: "unavailable" });
    expect(JSON.stringify((await run({ places })).data)).not.toMatch(/cost|price|amount|currency/i);
  });
});
