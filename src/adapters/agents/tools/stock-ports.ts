import type { CustodyScope } from "@/domains/custody/contract";
import type { StockIdentity } from "@/domains/custody/stock-read";
import type { PilotScope } from "@/domains/pilot/receiving";
import type { StockReadPort, ToolScope, WineIdentity } from "@/domains/agents/tools";
import { readPhysicalStock } from "@/adapters/pilot/physical-stock";
import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";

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

/**
 * Stock over the existing `readPhysicalStock`: the same repeated, consistency-checked
 * read the stock route serves, so a tool sees exactly what the stock screen sees.
 * It reads the whole venue (bounded at 10,000 rows by that reader) on every call.
 */
export function createStockReadPort(client: ReceivingDb, now: () => Date): StockReadPort {
  return {
    async readStock(scope) {
      const stock = await readPhysicalStock(client, custodyScope(scope), now);
      return {
        observedAt: stock.observation.completedAt,
        lots: stock.lots.map((lot) => ({
          businessId: lot.tenantId, venueId: lot.venueId, lotId: lot.lotId, locationId: lot.custodyLocationId,
          locationLabel: lot.locationLabel, packageCount: lot.packageCount, identity: wineIdentity(lot.identity),
        })),
        bottles: stock.bottles.map(({ bottle, custodyLocationId, locationLabel, identity }) => ({
          businessId: bottle.tenantId, venueId: bottle.venueId, bottleId: bottle.bottleId, lotId: bottle.lotId,
          locationId: custodyLocationId, locationLabel, status: bottle.status, remainingMl: bottle.remainingMl,
          capacityMl: bottle.capturedCapacityMl, identity: wineIdentity(identity),
        })),
      };
    },
  };
}
