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

type BottleState = History["bottle"];

/** One bottle state: version, status, ml, lot, wine and capacity. Moves and retirements bump `state_version`. */
function sameState(a: BottleState, b: BottleState): boolean {
  return a.bottleId === b.bottleId && a.stateVersion === b.stateVersion && a.status === b.status
    && a.remainingMl === b.remainingMl && a.lotId === b.lotId && a.wineId === b.wineId
    && a.capturedCapacityMl === b.capturedCapacityMl;
}

/**
 * The history read and the place read are two moments. They describe one
 * bottle state when the place row is missing for a retired bottle, or present
 * for a bottle that is not retired with the history's state.
 */
function agrees(history: History, located: Located | null): boolean {
  if (located === null) return history.retired;
  return !history.retired && sameState(located.bottle, history.bottle);
}

const ATTEMPTS = 2;

/**
 * One bottle: its history from the existing `readBottleHistory` (the caller-checked
 * RPC, bounded by that reader), and its current place from one row of
 * `pilot_stock_bottles`. A retired bottle has no row there, so it has no place.
 *
 * The place view also leaves out a bottle that is not retired but whose place
 * it cannot show: it inner-joins `custody_locations`, whose read policy hides
 * inactive locations. With no place row there is no state to compare, so the
 * pair is read again: when both history reads show the same live state and
 * neither pair has a place row, the bottle is returned with no place and
 * `placeUnavailable`, never with a guessed one. A pair of reads that disagree
 * is read again once, then refused; `observedAt` is when the last pair completed.
 */
export function createBottleReadPort(client: ReceivingDb, now: () => Date): BottleReadPort {
  return {
    async readBottle(scope, bottleId) {
      const custody = custodyScope(scope);
      // The history of a live bottle whose place row was missing on the previous attempt.
      let unplaced: History | null = null;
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
        const placeUnavailable = located === null && !history.retired && unplaced !== null && !unplaced.retired
          && sameState(unplaced.bottle, history.bottle);
        if (!agrees(history, located) && !placeUnavailable) {
          unplaced = located === null && !history.retired ? history : null;
          continue;
        }
        const observedAt = now().toISOString();
        const { bottle } = history;
        return {
          businessId: bottle.tenantId, venueId: bottle.venueId, bottleId: bottle.bottleId, lotId: bottle.lotId,
          wineId: bottle.wineId, status: bottle.status, remainingMl: bottle.remainingMl, capacityMl: bottle.capturedCapacityMl,
          retired: history.retired,
          place: located ? { locationId: located.custodyLocationId, label: located.locationLabel } : null,
          ...(placeUnavailable ? { placeUnavailable: true as const } : {}),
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
