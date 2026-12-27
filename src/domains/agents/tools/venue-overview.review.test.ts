import { describe, expect, it } from "vitest";

import { createReadToolRegistry } from "./index";
import { context, id } from "./fixtures.test-helper";
import { opsPorts, placeRow, type OpsData } from "./ops-fakes.test-helper";
import type { VenueOverviewOutput } from "./venue-overview";

const run = async (data: OpsData, ctx = context()) => {
  const result = await createReadToolRegistry(opsPorts(data).ports).run(ctx, "venue_overview", {});
  return { ...result, data: result.data as VenueOverviewOutput };
};

describe("venue_overview review fixes", () => {
  it("is not empty when active bins sit directly under the venue, with no rooms and no stock", async () => {
    const { data, read } = await run({ places: [placeRow(0, "venue", "Main"), placeRow(1, "bin", "Rack", { parentId: id(400) })] });
    expect(data.places).toMatchObject({ complete: true, activeRooms: 0, activeBins: 1 });
    expect(read).toBe("rows");
  });

  it("counts a nested bin under the room it sits in", async () => {
    const { data } = await run({ places: [
      placeRow(0, "venue", "Main"), placeRow(1, "room", "Cellar", { parentId: id(400) }),
      placeRow(2, "bin", "Rack", { parentId: id(401) }), placeRow(3, "bin", "Shelf", { parentId: id(402) }),
      placeRow(4, "bin", "Loose", { parentId: id(400) }),
    ] });
    expect(data.places).toMatchObject({ activeBins: 3 });
    expect(data.places.complete && data.places.rooms.map((room) => [room.name, room.activeBins])).toEqual([["Cellar", 2]]);
  });

  it("keeps the room list to the row limit and says how many are not shown", async () => {
    const places = [placeRow(0, "venue", "Main"), ...Array.from({ length: 6 }, (_, n) => placeRow(n + 1, "room", `Room ${n}`, { parentId: id(400) }))];
    const { data, truncated } = await run({ places }, context({ maxRows: 4 }));
    expect(data.places).toMatchObject({ complete: true, activeRooms: 6, roomsNotShown: 2 });
    expect(data.places.complete && data.places.rooms).toHaveLength(4);
    expect(truncated).toBe(true);
  });
});
