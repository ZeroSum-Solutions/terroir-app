import { describe, expect, it } from "vitest";

import { BUSINESS, turnContext, VENUE } from "@/domains/agents/conversation/turn-fakes.test-helper";
import { catalogEntry, fakePorts, identity, lot } from "@/domains/agents/tools/fixtures.test-helper";
import { readVenueNames } from "./venue-names";

const at = { businessId: BUSINESS, venueId: VENUE };
const context = (capabilities = ["can_view_catalog"]) => turnContext({ capabilities });
const wineOf = (n: number, producerName: string, wineName: string) => identity(n, { producerName, wineName });

describe("the names a live question is read with", () => {
  it("are this venue's stock, places and approved wines, once each", async () => {
    const { ports } = fakePorts({ stock: { lots: [lot(1, 1, 4, wineOf(1, "Alpha", "Hill Red"), { ...at, locationLabel: "Cellar" }), lot(2, 2, 1, wineOf(1, "Alpha", "Hill Red"), { ...at, locationLabel: "Bar" })] },
      catalog: [catalogEntry(2, { ...wineOf(2, "Bravo", "Vegan Red"), ...at }), catalogEntry(3, wineOf(3, "Elsewhere", "Purple Zebra"))] });
    expect(await readVenueNames(ports, context())).toEqual({ wines: [{ producer: "Alpha", name: "Hill Red" }, { producer: "Bravo", name: "Vegan Red" }], places: ["Cellar", "Bar"] });
  });

  it("can't be read when either read fails, or by a person who may not look wines up", async () => {
    const { ports } = fakePorts({}), fails = async () => { throw new Error("down"); };
    await expect(readVenueNames({ ...ports, stock: { ...ports.stock, readStock: fails } }, context())).rejects.toThrow("down");
    await expect(readVenueNames({ ...ports, catalog: { ...ports.catalog, listApproved: fails } }, context())).rejects.toThrow("down");
    await expect(readVenueNames(ports, context([]))).rejects.toThrow("names_not_readable");
  });
});
