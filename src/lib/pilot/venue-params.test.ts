import { describe, expect, it } from "vitest";
import { isBrokenVenueLink, venueScopeFromParams } from "./venue-params";

const business = "0A1B2C3D-0000-4000-8000-00000000AAAA";
const venue = "0A1B2C3D-0000-4000-8000-00000000BBBB";

describe("venueScopeFromParams", () => {
  it("lower-cases valid ids so every later exact comparison agrees", () => {
    const scope = venueScopeFromParams({ businessId: business, venueId: venue });
    expect(scope).toEqual({ businessId: business.toLowerCase(), venueId: venue.toLowerCase() });
    expect(isBrokenVenueLink(scope)).toBe(false);
  });
  it("keeps the other cases as they were", () => {
    expect(venueScopeFromParams({})).toBeUndefined();
    expect(venueScopeFromParams({ businessId: business, venueId: venue, tenantId: "x" })).toEqual({ businessId: "", venueId: "" });
    const scope = venueScopeFromParams({ businessId: "Not-An-Id", venueId: venue });
    expect(scope?.businessId).toBe("Not-An-Id");
    expect(isBrokenVenueLink(scope)).toBe(true);
  });
});
