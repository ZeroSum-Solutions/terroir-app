import { z } from "zod";
import { projectPhysicalStockRow } from "@/adapters/pilot/physical-stock";
import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { custodyId, custodyScopeSchema, type CustodyScope } from "@/domains/custody/contract";
import {
  exactBottleItemSchema,
  STOCK_PAGE_DEFAULT_LIMIT,
  STOCK_PAGE_MAX_LIMIT,
  type ExactBottleItem,
} from "@/domains/custody/stock-page";

const EXACT_BOTTLE_COLUMNS =
  "bottle_id,owner_tenant_id,venue_id,lot_id,wine_id,package_id,captured_capacity_ml,"
  + "remaining_ml,state_version,status,custody_location_id,location_label,identity_snapshot";

export type ExactPackageBottlesOptions = {
  placeId?: string;
  afterBottleId?: string;
  now?: () => Date;
};

export type ExactPackageBottlesResult = {
  packageId: string;
  placeId: string | null;
  limit: number;
  hasMore: boolean;
  nextAfterBottleId: string | null;
  bottles: ExactBottleItem[];
  asOf: string;
};

/**
 * Bounded server-side lookup returning exact live physical bottle IDs and lot IDs
 * for a chosen package (optionally narrowed to a place) so actions are ONLY ever
 * authorized on an explicitly selected exact bottle, never on a display representative.
 */
export async function readExactPackageBottles(
  client: ReceivingDb,
  rawScope: CustodyScope,
  rawPackageId: string,
  rawLimit: number = STOCK_PAGE_DEFAULT_LIMIT,
  options: ExactPackageBottlesOptions = {},
): Promise<ExactPackageBottlesResult> {
  const scope = custodyScopeSchema.parse(rawScope);
  const packageId = custodyId.parse(rawPackageId);
  const limit = z.number().int().min(1).max(STOCK_PAGE_MAX_LIMIT).parse(rawLimit);
  const placeId = options.placeId !== undefined ? custodyId.parse(options.placeId) : null;
  const afterBottleId = options.afterBottleId !== undefined ? custodyId.parse(options.afterBottleId) : null;
  const now = options.now ?? (() => new Date());

  let query = client
    .from("pilot_stock_bottles")
    .select(EXACT_BOTTLE_COLUMNS)
    .eq("owner_tenant_id", scope.tenantId)
    .eq("venue_id", scope.venueId)
    .eq("package_id", packageId);

  if (placeId !== null) {
    query = query.eq("custody_location_id", placeId);
  }
  if (afterBottleId !== null) {
    query = query.gt("bottle_id", afterBottleId);
  }

  // Request limit + 1 rows (inclusive range 0..limit) to detect hasMore in one bounded query.
  const { data, error } = await query.order("bottle_id", { ascending: true }).range(0, limit);
  if (error || !Array.isArray(data) || data.length > limit + 1) {
    throw new Error("stock_read_unavailable");
  }

  const projected: ExactBottleItem[] = [];
  let previousBottleId: string | null = afterBottleId;
  for (const rawRow of data) {
    const located = projectPhysicalStockRow(rawRow, scope);
    if (located.identity.packageId !== packageId) throw new Error("stock_scope_mismatch");
    if (placeId !== null && located.custodyLocationId !== placeId) throw new Error("stock_scope_mismatch");
    if (previousBottleId !== null && !(located.bottle.bottleId > previousBottleId)) {
      throw new Error("stock_cursor_invalid");
    }
    previousBottleId = located.bottle.bottleId;
    projected.push(exactBottleItemSchema.parse({
      bottleId: located.bottle.bottleId,
      lotId: located.bottle.lotId,
      custodyLocationId: located.custodyLocationId,
      locationLabel: located.locationLabel,
      status: located.bottle.status,
      remainingMl: located.bottle.remainingMl,
      capturedCapacityMl: located.bottle.capturedCapacityMl,
      stateVersion: located.bottle.stateVersion,
      identity: located.identity,
      isDisplayRepresentativeOnly: false,
    }));
  }

  const hasMore = projected.length > limit;
  const bottles = projected.slice(0, limit);
  const nextAfterBottleId = hasMore ? bottles[bottles.length - 1].bottleId : null;

  return {
    packageId,
    placeId,
    limit,
    hasMore,
    nextAfterBottleId,
    bottles,
    asOf: now().toISOString(),
  };
}
