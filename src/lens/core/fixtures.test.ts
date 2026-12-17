import { describe, expect, it } from "vitest";
import { parseStockWorkspace } from "@/domains/custody/stock-read";
import { BOTTLES, collectorFixture, countFixture, deliveryFixture, shelvesFixture, venueFixture, WINE_LIST } from "./fixtures";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

describe("fixtures", () => {
  it("are a valid venue with three places and the Chardonnay open at 600 ml", () => {
    const venue = parseStockWorkspace(venueFixture());
    expect(venue.context).toEqual({ businessName: "Sample Hospitality", venueName: "Sample House" });
    expect(new Set(venue.lots.map((lot) => lot.locationLabel))).toEqual(new Set(["Cool room", "Main cellar", "Bar"]));
    expect(venue.bottles.filter(({ bottle }) => bottle.status === "open").length).toBeGreaterThanOrEqual(2);
    expect(venue.bottles.find(({ bottle }) => bottle.bottleId === BOTTLES.chardonnay)!.bottle.remainingMl).toBe(600);
  });
  it("use fixed lowercase UUIDs and six to eight invented wines", () => {
    expect(WINE_LIST.length).toBeGreaterThanOrEqual(6);
    expect(WINE_LIST.length).toBeLessThanOrEqual(8);
    const ids = [...WINE_LIST.flatMap((wine) => [wine.wineId, wine.packageId]), ...shelvesFixture().flatMap((shelf) => [shelf.shelfId, ...shelf.slots.map((slot) => slot.slotId)])];
    for (const id of ids) expect(id).toMatch(UUID);
    expect(new Set(ids).size).toBe(ids.length);
  });
  it("hold one uncertain delivery, a count at 0 and about ten collector bottles", () => {
    const delivery = deliveryFixture();
    expect(delivery).toMatchObject({ reference: "D-1042", status: "waiting" });
    expect(delivery.lines).toEqual([expect.objectContaining({ packages: 12, vintage: { stated: 2021, uncertain: true } })]);
    expect(countFixture().entries).toEqual({});
    expect(collectorFixture().bottles).toHaveLength(10);
    expect(venueFixture()).toEqual(venueFixture());
  });
});
