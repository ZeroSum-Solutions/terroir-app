import type { BottleReadPort } from "@/domains/agents/tools";
import { BottleHistoryUnavailable, readBottleHistory } from "@/adapters/pilot/bottle-history";
import { projectPhysicalStockRow } from "@/adapters/pilot/physical-stock";
import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { custodyScope, wineIdentity } from "./stock-ports";

/** The same columns `readPhysicalStock` reads, so `projectPhysicalStockRow` applies unchanged. */
const BOTTLE_COLUMNS = "bottle_id,owner_tenant_id,venue_id,lot_id,wine_id,package_id,captured_capacity_ml,remaining_ml,"
  + "state_version,status,custody_location_id,location_label,identity_snapshot";

export class BottleReadUnavailable extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "BottleReadUnavailable";
  }
}

/** `readBottleHistory` reports a missing bottle and a failed read alike; one id-only row tells them apart. */
async function bottleExists(client: ReceivingDb, tenantId: string, venueId: string, bottleId: string): Promise<boolean> {
  const { data, error } = await client.from("physical_bottles").select("id")
    .eq("owner_tenant_id", tenantId).eq("venue_id", venueId).eq("id", bottleId).limit(1);
  if (error || !Array.isArray(data)) throw new BottleReadUnavailable("bottle_read_unavailable");
  return data.length > 0;
}

type History = Awaited<ReturnType<typeof readBottleHistory>>;
type Located = ReturnType<typeof projectPhysicalStockRow>;

/**
 * The history read and the place read are two moments. They describe one
 * bottle state only when the place row exists exactly when the bottle is not
 * retired, and the place row's state (version, status, ml, lot, wine,
 * capacity) is the history's. Moves and retirements bump `state_version`.
 */
function agrees(history: History, located: Located | null): boolean {
  if (located === null) return history.retired;
  const a = located.bottle, b = history.bottle;
  return !history.retired && a.bottleId === b.bottleId && a.stateVersion === b.stateVersion && a.status === b.status
    && a.remainingMl === b.remainingMl && a.lotId === b.lotId && a.wineId === b.wineId
    && a.capturedCapacityMl === b.capturedCapacityMl;
}

const ATTEMPTS = 2;

/**
 * One bottle: its history from the existing `readBottleHistory` (the caller-checked
 * RPC, bounded by that reader), and its current place from one row of
 * `pilot_stock_bottles`. A retired bottle has no row there, so it has no place.
 * A pair of reads that disagree is read again once, then refused; `observedAt`
 * is when the agreeing pair completed.
 */
export function createBottleReadPort(client: ReceivingDb, now: () => Date): BottleReadPort {
  return {
    async readBottle(scope, bottleId) {
      const custody = custodyScope(scope);
      for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
        let history: History;
        try {
          history = await readBottleHistory(client, scope.actorUserId, custody, bottleId, now);
        } catch (error) {
          if (error instanceof BottleHistoryUnavailable && error.message === "history_bottle_unavailable"
            && !(await bottleExists(client, custody.tenantId, custody.venueId, bottleId))) return null;
          throw error;
        }
        const { data, error } = await client.from("pilot_stock_bottles").select(BOTTLE_COLUMNS)
          .eq("owner_tenant_id", custody.tenantId).eq("venue_id", custody.venueId).eq("bottle_id", bottleId).limit(2);
        if (error || !Array.isArray(data) || data.length > 1) throw new BottleReadUnavailable("bottle_place_unavailable");
        const located = data.length === 1 ? projectPhysicalStockRow(data[0], custody) : null;
        if (located && located.bottle.bottleId !== history.bottle.bottleId) throw new BottleReadUnavailable("bottle_place_mismatch");
        if (!agrees(history, located)) continue;
        const observedAt = now().toISOString();
        const { bottle } = history;
        return {
          businessId: bottle.tenantId, venueId: bottle.venueId, bottleId: bottle.bottleId, lotId: bottle.lotId,
          wineId: bottle.wineId, status: bottle.status, remainingMl: bottle.remainingMl, capacityMl: bottle.capturedCapacityMl,
          retired: history.retired,
          place: located ? { locationId: located.custodyLocationId, label: located.locationLabel } : null,
          identity: located ? wineIdentity(located.identity) : null,
          events: history.events.map((event) => ({
            eventId: event.eventId, kind: event.kind, occurredAt: event.occurredAt, recordedAt: event.recordedAt,
            locationId: event.custodyLocationId, beforeMl: event.before.remainingMl, afterMl: event.after.remainingMl,
            statusAfter: event.after.status, reversesEventId: event.reversesEventId,
          })),
          observedAt,
        };
      }
      throw new BottleReadUnavailable("bottle_read_inconsistent");
    },
  };
}
