type Param = string | string[] | undefined;
export type VenueParams = { businessId?: Param; venueId?: Param; tenantId?: Param };

/**
 * The venue an address names, for a page that only works at a venue.
 * No ids at all means none was chosen. Anything else that is not one business and one venue is a broken link, and so is
 * any personal collection id: it comes back with empty ids, which the server refuses. Dropping it instead would let the
 * server fall back to the person's only venue and show that venue's figures under another workspace's name.
 */
export function venueScopeFromParams({ businessId, venueId, tenantId }: VenueParams): { businessId: string; venueId: string } | undefined {
  if (businessId === undefined && venueId === undefined && tenantId === undefined) return undefined;
  const one = (value: Param) => (typeof value === "string" && tenantId === undefined ? (ID.test(value) ? value.toLowerCase() : value) : "");
  return { businessId: one(businessId), venueId: one(venueId) };
}

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** True when the address names something that can never be a venue. No venue at all is not broken: the server picks or asks. */
export function isBrokenVenueLink(scope: { businessId: string; venueId: string } | undefined): boolean {
  return scope !== undefined && !(ID.test(scope.businessId) && ID.test(scope.venueId));
}
