import type { CustodyScope } from "@/domains/custody/contract";
import type { StockIdentity, StockLot } from "@/domains/custody/stock-read";
import type { PilotScope } from "@/domains/pilot/receiving";
import { z } from "zod";

import { UNSEEN_CHECK_MAX_PLACES, type StockReadPort, type StockSnapshot, type StockedWine, type ToolScope, type WineIdentity } from "@/domains/agents/tools";
import { readPhysicalStock } from "@/adapters/pilot/physical-stock";
import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { readStockSummary } from "@/adapters/pilot/stock-query/stock-summary";

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i).transform((id) => id.toLowerCase());

/**
 * The one mapping from a tool scope to the pilot read scopes.
 *
 * Assumption until the shared context lands: `actorId` (from `actor.memberId`)
 * is `public.actors.id`, the id `CustodyScope.actorId` and the bottle-history
 * RPC check grants against; `actorUserId` (from `actor.userId`) is the auth user.
 */
export function custodyScope(scope: ToolScope): CustodyScope {
  return { actorId: scope.actorId, tenantId: scope.businessId, venueId: scope.venueId };
}

export function pilotScope(scope: ToolScope): PilotScope {
  return { businessId: scope.businessId, venueId: scope.venueId };
}

export function wineIdentity(identity: StockIdentity): WineIdentity {
  return {
    wineId: identity.wineId, packageId: identity.packageId, producerName: identity.producerName,
    wineName: identity.wineName, vintageKind: identity.vintageKind, vintageYear: identity.vintageYear,
    volumeMl: identity.volumeMl,
  };
}

const stockedWine = ({ identity, packageKind }: Pick<StockLot, "identity" | "packageKind">): StockedWine =>
  ({ ...wineIdentity(identity), ...(packageKind ? { packageKind } : {}) });

/**
 * Stock for the agent tools from the bounded database summary
 * (`readStockSummary`, migration 0174): balances and open bottles one per row,
 * sealed and closed bottles counted per lot and place, in pages of at most 500
 * rows. It is a SECURITY INVOKER function, so the caller's row policies decide
 * what it sees, the same as the stock screen's `readPhysicalStock`. Only when
 * the function is missing does the port fall back to `readPhysicalStock`,
 * which lists live bottles and only counts finished ones. The tools give the
 * same answers over both (see `assembleBottles`), with one accepted
 * difference: the summary also names places that hold only finished bottles,
 * so past `UNSEEN_CHECK_MAX_PLACES` places it says it can't count unseen
 * bottles where the full read still can. No stock quantity differs.
 *
 * A port is built per request, and it reads each scope ONCE and hands every
 * later tool call in the turn the same snapshot, a failed read included. So a
 * turn costs one venue read however many stock calls the model makes, and
 * every answer in the turn agrees on one moment.
 */
export function createStockReadPort(client: ReceivingDb, now: () => Date): StockReadPort {
  const reads = new Map<string, Promise<StockSnapshot>>();
  return {
    readStock(scope) {
      const key = `${scope.actorId}:${scope.businessId}:${scope.venueId}`;
      let read = reads.get(key);
      if (read === undefined) {
        read = readStockOnce(client, scope, now);
        reads.set(key, read);
      }
      return read;
    },

    /**
     * One exact count from `physical_bottles`, no rows returned (`head`). Its
     * read policy checks the business and venue but not the place, so it still
     * counts a bottle at a place that was switched off. Live means not retired
     * and sealed or open. The same scoped client as every other read: no
     * service role and no RPC. The count is the server's, never a total minus
     * the snapshot's rows.
     */
    async countUnseenBottles(scope, filter, seenLocationIds) {
      const seen = [...new Set(seenLocationIds.map((id) => uuid.parse(id)))].sort();
      // A longer exclusion list would make a long request: say the bottles could not be counted, without sending it.
      if (seen.length > UNSEEN_CHECK_MAX_PLACES) return { count: null };
      let query = client.from("physical_bottles").select("id", { count: "exact", head: true }).eq("owner_tenant_id", scope.businessId)
        .eq("venue_id", scope.venueId).eq("retired", false).in("status", ["sealed", "open"]);
      if (filter.wineId !== undefined) query = query.eq("wine_id", uuid.parse(filter.wineId));
      if (seen.length > 0) query = query.not("custody_location_id", "in", `(${seen.join(",")})`);
      const { count, error } = await query;
      if (error || typeof count !== "number" || !Number.isSafeInteger(count) || count < 0) {
        throw new UnseenBottleUnavailable("unseen_bottle_unavailable");
      }
      return { count };
    },
  };
}

/** Every tool call in the turn shares this snapshot, so it is frozen: a tool that changed it would change the others' answers. */
function freezeSnapshot(snapshot: StockSnapshot): StockSnapshot {
  for (const row of [...snapshot.lots, ...snapshot.bottles]) Object.freeze(Object.freeze(row).identity);
  Object.freeze(snapshot.lots);
  Object.freeze(snapshot.bottles);
  return Object.freeze(snapshot);
}

async function readStockOnce(client: ReceivingDb, scope: ToolScope, now: () => Date): Promise<StockSnapshot> {
  const custody = custodyScope(scope);
  const stock = await readStockSummary(client, custody, now) ?? await readPhysicalStock(client, custody, now);
  return freezeSnapshot({
    observedAt: stock.observation.completedAt,
    lots: stock.lots.map((lot) => ({
      businessId: lot.tenantId, venueId: lot.venueId, lotId: lot.lotId, locationId: lot.custodyLocationId,
      locationLabel: lot.locationLabel, packageCount: lot.packageCount, identity: stockedWine(lot),
      // Sealed stock with no tracked bottle was never set up (the Service page’s own rule), and the database refuses a count of it (0172).
      ...(lot.packageCount > 0 && lot.materializedCount === 0 ? { needsSetup: true as const } : {}),
    })),
    bottles: stock.bottles.map(({ bottle, custodyLocationId, locationLabel, identity, packageKind }) => ({
      businessId: bottle.tenantId, venueId: bottle.venueId, bottleId: bottle.bottleId, lotId: bottle.lotId,
      locationId: custodyLocationId, locationLabel, status: bottle.status, remainingMl: bottle.remainingMl,
      capacityMl: bottle.capturedCapacityMl, identity: stockedWine({ identity, packageKind }),
    })),
  });
}

export class UnseenBottleUnavailable extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "UnseenBottleUnavailable";
  }
}
